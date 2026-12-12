// Ported logic
use super::stop_signal::StopSignal;
use crate::audio_config::RING_BUFFER_SAMPLES;
use anyhow::Result;
use ringbuf::{
    traits::{Producer, Split},
    HeapCons, HeapProd, HeapRb,
};
use std::collections::VecDeque;
use std::rc::Rc;
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tracing::error;
use wasapi::{
    get_default_device, DeviceCollection, Direction, DisconnectReason, EventCallbacks, SampleType,
    ShareMode, WaveFormat,
};
use std::mem::ManuallyDrop;
use windows::core::{implement, ComInterface, IUnknown, HRESULT, PCWSTR};
use windows::Win32::Foundation::{CloseHandle, FALSE, HANDLE, WAIT_OBJECT_0};
use windows::Win32::Media::Audio::{
    ActivateAudioInterfaceAsync, IActivateAudioInterfaceAsyncOperation,
    IActivateAudioInterfaceCompletionHandler, IActivateAudioInterfaceCompletionHandler_Impl,
    IAudioCaptureClient, IAudioClient, AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED,
    AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
    AUDCLNT_STREAMFLAGS_LOOPBACK, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
    AUDIOCLIENT_ACTIVATION_PARAMS, AUDIOCLIENT_ACTIVATION_PARAMS_0,
    AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK, AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS,
    PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE, VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
    WAVEFORMATEX,
};
use windows::Win32::System::Com::StructuredStorage::{
    PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0,
};
use windows::Win32::System::Com::BLOB;
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
use windows::Win32::System::Variant::VT_BLOB;

struct WakerState {
    shutdown: bool,
}

/// COM must be initialized on every thread that uses it. The loopback thread
/// and these device helpers never did: they leaned on whatever other thread in
/// the process happened to hold the multithreaded apartment (Chromium's pool
/// workers, inside Electron). With no such thread — reproduced in plain Node —
/// every call fails with CO_E_NOTINITIALIZED (0x800401F0): "WASAPI init failed:
/// default render device unavailable", i.e. no system audio at all. cpal
/// already does this for the microphone. On a thread that is already an STA
/// (Electron's main thread) the call returns RPC_E_CHANGED_MODE and the
/// existing apartment keeps serving the calls — so this is a no-op there.
struct ComGuard(bool);

impl ComGuard {
    fn enter() -> Self {
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
        // S_OK and S_FALSE both need a matching CoUninitialize; failure does not.
        ComGuard(unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok())
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.0 {
            unsafe { windows::Win32::System::Com::CoUninitialize() };
        }
    }
}

pub struct SpeakerInput {
    device_id: Option<String>,
}

/// Consecutive `IAudioCaptureClient` read failures before the loop gives up
/// and surfaces the stream as stopped. A single failure can be transient; a
/// run of them is the signature of AUDCLNT_E_DEVICE_INVALIDATED (headset
/// unplugged, driver reset, Windows switching the endpoint) — which until
/// 2026-09-11 was logged and then `continue`d forever, so JS saw a quiet
/// ring buffer indistinguishable from a silent meeting.
const MAX_CONSECUTIVE_READ_FAILURES: u32 = 5;

/// How long the loopback loop waits for an event before treating the endpoint
/// as idle. WASAPI loopback raises NO events while nothing is rendering, so a
/// quiet meeting (waiting room, nobody talking yet) produced no frames at all:
/// no zero keepalives reached the STT socket, and providers that rely on them
/// (NativelyPro relay, ElevenLabs) idle-timed-out and spent the start of the
/// call in reconnect backoff. Each idle wait now pushes that much silence, so
/// the stream is continuous like the macOS CoreAudio tap. (Cluely gets the
/// same effect by rendering silence to the endpoint.) While audio plays the
/// event pulses every engine period (~10 ms), so 200 ms only elapses on real
/// silence or a long scheduler stall.
const IDLE_WAIT_MS: u32 = 200;

pub struct SpeakerStream {
    consumer: Option<HeapCons<f32>>,
    waker_state: Arc<Mutex<WakerState>>,
    capture_thread: Option<thread::JoinHandle<()>>,
    actual_sample_rate: u32,
    data_ready: Arc<(Mutex<bool>, Condvar)>,
    stop_signal: Arc<StopSignal>,
}

impl SpeakerStream {
    pub fn sample_rate(&self) -> u32 {
        self.actual_sample_rate
    }

    pub fn take_consumer(&mut self) -> Option<HeapCons<f32>> {
        self.consumer.take()
    }

    /// The reason the capture loop stopped on its own (device invalidated),
    /// once. `None` while healthy.
    pub fn take_stop_error(&self) -> Option<String> {
        self.stop_signal.take()
    }

    pub fn backend_name(&self) -> &'static str {
        "wasapi"
    }

    pub fn data_ready_signal(&self) -> Arc<(Mutex<bool>, Condvar)> {
        self.data_ready.clone()
    }
}

// LIMITATION: We currently only capture from the eMultimedia/eConsole default
// render device (or a user-specified id). Many VoIP apps (Zoom, Teams, Discord,
// Meet) route audio to the eCommunications default — which the user can configure
// independently in Sound Settings. Loopback on the multimedia-default captures
// nothing while the meeting plays through the comms-default device. Adding
// eCommunications support requires raw windows-rs IMMDeviceEnumerator since
// wasapi 0.13 has no Role API. Tracked for follow-up.
fn find_device_by_id(direction: &Direction, device_id: &str) -> Option<wasapi::Device> {
    let collection = DeviceCollection::new(direction).ok()?;
    let count = collection.get_nbr_devices().ok()?;

    for i in 0..count {
        if let Ok(device) = collection.get_device_at_index(i) {
            if let Ok(id) = device.get_id() {
                if id == device_id {
                    return Some(device);
                }
            }
        }
    }
    None
}

pub fn list_output_devices() -> Result<Vec<(String, String)>> {
    let _com = ComGuard::enter();
    let collection =
        DeviceCollection::new(&Direction::Render).map_err(|e| anyhow::anyhow!("{}", e))?;
    let count = collection
        .get_nbr_devices()
        .map_err(|e| anyhow::anyhow!("{}", e))?;
    let mut list = Vec::new();
    
    let comms_id = default_communications_device_uid();

    for i in 0..count {
        if let Ok(device) = collection.get_device_at_index(i) {
            let id = device.get_id().unwrap_or_default();
            let mut name = device.get_friendlyname().unwrap_or_default();
            if !id.is_empty() {
                if Some(id.clone()) == comms_id {
                    name.push_str(" (Default Communications)");
                }
                list.push((id, name));
            }
        }
    }
    Ok(list)
}

/// Returns the WASAPI device id of the current default render device on the
/// eMultimedia/eConsole role, or empty string on failure. JS polls this so the
/// SystemAudioCapture follows the user's output route when they switch
/// devices mid-meeting. Note: this still doesn't track the eCommunications
/// role separately (a known limitation tracked in find_device_by_id).
pub fn default_output_device_uid() -> String {
    let _com = ComGuard::enter();
    match get_default_device(&Direction::Render) {
        Ok(dev) => dev.get_id().unwrap_or_default(),
        Err(_) => String::new(),
    }
}

/// Returns the WASAPI device id of the current default render device on the
/// eCommunications role, or None on failure. This is often different from eConsole
/// and is used by VoIP apps like Zoom, Teams, Meet.
pub fn default_communications_device_uid() -> Option<String> {
    let _com = ComGuard::enter();
    unsafe {
        use windows::Win32::Media::Audio::{eCommunications, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
        use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};
        
        let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
        let device = enumerator.GetDefaultAudioEndpoint(eRender, eCommunications).ok()?;
        take_device_id(device.GetId().ok()?)
    }
}

/// IMMDevice::GetId hands back a CoTaskMem-allocated string the caller owns.
/// Both callers below are polled during meetings, so it must be freed.
unsafe fn take_device_id(p: windows::core::PWSTR) -> Option<String> {
    let id = p.to_string().ok();
    windows::Win32::System::Com::CoTaskMemFree(Some(p.0 as *const core::ffi::c_void));
    id
}

/// Current output peak (0.0–1.0) of every active render endpoint, read from
/// each endpoint's IAudioMeterInformation — no capture stream is opened. Lets
/// JS see that a meeting is playing on a device the loopback is NOT bound to
/// (the eCommunications default, or a device chosen inside Zoom/Teams), which
/// otherwise looks exactly like a silent meeting. Empty on any COM failure.
pub fn output_device_peaks() -> Vec<(String, f32)> {
    let _com = ComGuard::enter();
    unsafe {
        use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
        use windows::Win32::Media::Audio::{eRender, IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE};
        use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};

        let mut peaks = Vec::new();
        let Ok(enumerator) = CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL) else {
            return peaks;
        };
        let Ok(collection) = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) else {
            return peaks;
        };
        for i in 0..collection.GetCount().unwrap_or(0) {
            let Ok(device) = collection.Item(i) else { continue };
            let Some(id) = device.GetId().ok().and_then(|p| take_device_id(p)) else { continue };
            let Ok(meter) = device.Activate::<IAudioMeterInformation>(CLSCTX_ALL, None) else { continue };
            if let Ok(peak) = meter.GetPeakValue() {
                peaks.push((id, peak));
            }
        }
        peaks
    }
}

impl SpeakerInput {
    pub fn new(device_id: Option<String>) -> Result<Self> {
        let device_id = device_id.filter(|id| !id.is_empty() && id != "default");
        Ok(Self { device_id })
    }

    /// Spawn the WASAPI capture thread and wait for it to report its real
    /// sample rate. Returns Err if init fails or times out, so callers can
    /// surface the failure to JS instead of silently degrading to a fake
    /// stream that produces zero samples.
    pub fn stream(self) -> Result<SpeakerStream> {
        let rb = HeapRb::<f32>::new(RING_BUFFER_SAMPLES);
        let (producer, consumer) = rb.split();

        let waker_state = Arc::new(Mutex::new(WakerState { shutdown: false }));
        let data_ready = Arc::new((Mutex::new(false), Condvar::new()));
        let stop_signal = Arc::new(StopSignal::new());
        let (init_tx, init_rx) = mpsc::channel();

        let waker_clone = waker_state.clone();
        let data_ready_clone = data_ready.clone();
        let stop_signal_clone = stop_signal.clone();
        let device_id = self.device_id;

        let capture_thread = thread::spawn(move || {
            if let Err(e) = Self::capture_audio_loop(
                producer,
                waker_clone,
                data_ready_clone,
                stop_signal_clone,
                init_tx,
                device_id,
            ) {
                error!("Audio capture loop failed: {}", e);
            }
        });

        let actual_sample_rate = match init_rx.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok(rate)) => rate,
            Ok(Err(e)) => {
                // Init failed. Tear down the thread we just spawned (it'll exit
                // on its own since capture_audio_loop already returned), then
                // bubble the error up to lib.rs which calls tsfn.call(Err(...)).
                if let Ok(mut state) = waker_state.lock() {
                    state.shutdown = true;
                }
                let _ = capture_thread.join();
                return Err(anyhow::anyhow!("WASAPI init failed: {}", e));
            }
            Err(_) => {
                if let Ok(mut state) = waker_state.lock() {
                    state.shutdown = true;
                }
                let _ = capture_thread.join();
                return Err(anyhow::anyhow!(
                    "WASAPI init timed out after 5s (no default render device, or device busy in exclusive mode)"
                ));
            }
        };

        Ok(SpeakerStream {
            consumer: Some(consumer),
            waker_state,
            capture_thread: Some(capture_thread),
            actual_sample_rate,
            data_ready,
            stop_signal,
        })
    }

    fn capture_audio_loop(
        mut producer: HeapProd<f32>,
        waker_state: Arc<Mutex<WakerState>>,
        data_ready: Arc<(Mutex<bool>, Condvar)>,
        stop_signal: Arc<StopSignal>,
        init_tx: mpsc::Sender<Result<u32>>,
        device_id: Option<String>,
    ) -> Result<()> {
        // Held for the whole loop: every COM object below lives on this thread.
        let _com = ComGuard::enter();
        // The default output, picked in Settings or not, leaves Natively's own
        // sound out; any other device is captured whole.
        let default_output = match device_id.as_deref() {
            None => true,
            Some(id) => default_output_device_uid() == id,
        };
        if default_output {
            match ProcessLoopback::start(std::process::id()) {
                Ok(source) => {
                    let _ = init_tx.send(Ok(source.sample_rate));
                    eprintln!(
                        "[SystemAudio-WASAPI] Capturing every app except Natively (process loopback, {} Hz)",
                        source.sample_rate
                    );
                    run_capture_loop(
                        &mut producer,
                        &waker_state,
                        &data_ready,
                        &stop_signal,
                        source.sample_rate,
                        |ms| source.wait(ms),
                        |out| source.read(out),
                        || source.stop(),
                    );
                    return Ok(());
                }
                // Older Windows, or a refused activation: the whole device as
                // before, and the read-aloud text guard is the only echo guard.
                Err(e) => eprintln!(
                    "[SystemAudio-WASAPI] Process loopback unavailable ({}); capturing the whole output device",
                    e
                ),
            }
        }
        let init_result = (|| -> Result<_> {
            // Resolve target render device. If the saved device_id is stale
            // (unplugged, renamed, fresh install with leftover settings) we
            // must NOT panic — fall through to the default. If even that
            // errors, propagate via ? so init_tx surfaces the failure to JS
            // instead of letting the thread die silently and leaving callers
            // with a fake 44100Hz stream that never produces samples.
            let device = match device_id.as_deref() {
                Some(id) if !id.is_empty() => match find_device_by_id(&Direction::Render, id) {
                    Some(d) => d,
                    None => get_default_device(&Direction::Render)
                        .map_err(|e| anyhow::anyhow!("device '{}' not found and default lookup failed: {}", id, e))?,
                },
                _ => get_default_device(&Direction::Render)
                    .map_err(|e| anyhow::anyhow!("default render device unavailable: {}", e))?,
            };

            let mut audio_client = device
                .get_iaudioclient()
                .map_err(|e| anyhow::anyhow!("{}", e))?;
            let device_format = audio_client
                .get_mixformat()
                .map_err(|e| anyhow::anyhow!("{}", e))?;
            let actual_rate = device_format.get_samplespersec();
            let desired_format =
                WaveFormat::new(32, 32, &SampleType::Float, actual_rate as usize, 1, None);

            let (_def_time, min_time) = audio_client
                .get_periods()
                .map_err(|e| anyhow::anyhow!("{}", e))?;
            // For WASAPI loopback: device=Render, but initialize with Direction::Capture
            // This triggers AUDCLNT_STREAMFLAGS_LOOPBACK flag in wasapi
            audio_client
                .initialize_client(
                    &desired_format,
                    min_time,
                    &Direction::Capture,
                    &ShareMode::Shared,
                    true,
                )
                .map_err(|e| anyhow::anyhow!("{}", e))?;
            let h_event = audio_client
                .set_get_eventhandle()
                .map_err(|e| anyhow::anyhow!("{}", e))?;
            let render_client = audio_client
                .get_audiocaptureclient()
                .map_err(|e| anyhow::anyhow!("{}", e))?;
            audio_client
                .start_stream()
                .map_err(|e| anyhow::anyhow!("{}", e))?;

            // Session-disconnect notification (IAudioSessionEvents::
            // OnSessionDisconnected). This is the signal that fires when the
            // endpoint is removed or the format changes REGARDLESS of buffer
            // activity — an invalidated endpoint that simply stops pulsing
            // its event never reaches the read-failure counter below, because
            // the idle wait timeout is also what silence looks like. Both the
            // control and the callbacks must stay alive for the loop's
            // lifetime (the registration holds only a Weak). Registration
            // failure is non-fatal: the read-failure counter still applies.
            let session_notification = (|| -> Result<(wasapi::AudioSessionControl, Rc<EventCallbacks>)> {
                let control = audio_client
                    .get_audiosessioncontrol()
                    .map_err(|e| anyhow::anyhow!("{}", e))?;
                let mut callbacks = EventCallbacks::new();
                let signal = stop_signal.clone();
                callbacks.set_disconnected_callback(move |reason: DisconnectReason| {
                    let msg = format!("WASAPI audio session disconnected ({:?})", reason);
                    eprintln!("[SystemAudio-WASAPI] {}", msg);
                    signal.raise(msg);
                });
                let callbacks = Rc::new(callbacks);
                control
                    .register_session_notification(Rc::downgrade(&callbacks))
                    .map_err(|e| anyhow::anyhow!("{}", e))?;
                Ok((control, callbacks))
            })();
            let session_notification = match session_notification {
                Ok(v) => Some(v),
                Err(e) => {
                    error!("[SystemAudio-WASAPI] session notification unavailable ({}); relying on read failures only", e);
                    None
                }
            };

            Ok((h_event, render_client, actual_rate, audio_client, session_notification))
        })();

        match init_result {
            Ok((h_event, render_client, sample_rate, audio_client, session_notification)) => {
                let _ = init_tx.send(Ok(sample_rate));
                run_capture_loop(
                    &mut producer,
                    &waker_state,
                    &data_ready,
                    &stop_signal,
                    sample_rate,
                    |ms| h_event.wait_for_event(ms).is_ok(),
                    |out| {
                        let mut bytes = VecDeque::new();
                        // 32-bit float, 1 channel: 4 bytes a frame.
                        render_client
                            .read_from_device_to_deque(4, &mut bytes)
                            .map_err(|e| anyhow::anyhow!("{}", e))?;
                        out.extend(
                            bytes
                                .make_contiguous()
                                .chunks_exact(4)
                                .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])),
                        );
                        Ok(())
                    },
                    || {
                        let _ = audio_client.stop_stream();
                    },
                );
                // Keep the registration alive for the whole loop; dropped here.
                drop(session_notification);
            }
            Err(e) => {
                let _ = init_tx.send(Err(e));
            }
        }
        Ok(())
    }
}

/// The loop both capture sources share. `wait` blocks up to the given
/// milliseconds for a buffer (false on a timeout or a failed wait), `read`
/// appends the queued mono samples, `stop` stops the stream.
#[allow(clippy::too_many_arguments)]
fn run_capture_loop(
    producer: &mut HeapProd<f32>,
    waker_state: &Mutex<WakerState>,
    data_ready: &(Mutex<bool>, Condvar),
    stop_signal: &StopSignal,
    sample_rate: u32,
    mut wait: impl FnMut(u32) -> bool,
    mut read: impl FnMut(&mut Vec<f32>) -> Result<()>,
    stop: impl Fn(),
) {
    let mut consecutive_read_failures: u32 = 0;
    // Sized to half the ring so one fill can never overflow it (at
    // 176.4 kHz+ a full 200 ms would be more than the whole ring).
    let idle_silence = vec![0.0f32; RING_BUFFER_SAMPLES / 2];
    let idle_wait = Duration::from_millis(IDLE_WAIT_MS as u64);
    let mut last_fill = Instant::now();
    let mut samples = Vec::new();
    loop {
        // The session-disconnect callback raises the signal from the COM
        // notification thread; leave promptly so the DSP loop surfaces it
        // instead of waiting on a dead event.
        if stop_signal.is_raised() || waker_state.lock().unwrap().shutdown {
            stop();
            break;
        }

        // Timeout is normal when no audio is playing: loopback fires no events
        // during silence. Fill the gap with real silence (see IDLE_WAIT_MS)
        // instead of emitting nothing. Silence is sized from real elapsed time
        // since the last samples, never per wakeup: a failing wait must not
        // flood the ring with zeros.
        if !wait(IDLE_WAIT_MS) {
            let gap = last_fill.elapsed();
            if gap >= idle_wait {
                let n = ((gap.as_secs_f64() * sample_rate as f64) as usize).min(idle_silence.len());
                let _ = producer.push_slice(&idle_silence[..n]);
                last_fill = Instant::now();
            }
            continue;
        }

        samples.clear();
        if let Err(e) = read(&mut samples) {
            error!("Failed to read audio data: {}", e);
            consecutive_read_failures += 1;
            if consecutive_read_failures >= MAX_CONSECUTIVE_READ_FAILURES {
                let reason = format!(
                    "WASAPI loopback read failed {} times in a row (device invalidated or endpoint changed): {}",
                    consecutive_read_failures, e
                );
                eprintln!("[SystemAudio-WASAPI] {}", reason);
                stop_signal.raise(reason);
                stop();
                break;
            }
            continue;
        }
        consecutive_read_failures = 0;

        if !samples.is_empty() {
            let _ = producer.push_slice(&samples);
            last_fill = Instant::now();
            let (lock, cvar) = data_ready;
            *lock.lock().unwrap() = true;
            cvar.notify_all();
        }
    }
}

/// Process loopback (Windows 10 2004 and later): every app's sound except
/// Natively's own process tree. The read-aloud voice plays from that tree (the
/// renderer, Chromium's audio service and the Piper worker are children of the
/// main process this module is loaded in), so it is no longer transcribed as
/// the interviewer. Used for the default output only: any other device picked
/// in Settings keeps device loopback, and so does any failure here.
struct ProcessLoopback {
    client: IAudioClient,
    capture: IAudioCaptureClient,
    event: HANDLE,
    sample_rate: u32,
}

#[implement(IActivateAudioInterfaceCompletionHandler)]
struct ActivationDone {
    done: mpsc::SyncSender<()>,
}

impl IActivateAudioInterfaceCompletionHandler_Impl for ActivationDone {
    fn ActivateCompleted(
        &self,
        _operation: Option<&IActivateAudioInterfaceAsyncOperation>,
    ) -> windows::core::Result<()> {
        let _ = self.done.try_send(());
        Ok(())
    }
}

impl ProcessLoopback {
    fn start(exclude_pid: u32) -> Result<Self> {
        // Process loopback has no mix format: ask for mono float at the default
        // device's rate, as the device path does, and let the engine convert.
        let sample_rate = get_default_device(&Direction::Render)
            .and_then(|d| d.get_iaudioclient())
            .and_then(|c| c.get_mixformat())
            .map(|f| f.get_samplespersec())
            .unwrap_or(48_000);
        unsafe {
            let params = AUDIOCLIENT_ACTIVATION_PARAMS {
                ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
                Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
                    ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                        TargetProcessId: exclude_pid,
                        ProcessLoopbackMode: PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
                    },
                },
            };
            // A VT_BLOB pointing at `params`, which outlives the activation below.
            let prop = PROPVARIANT {
                Anonymous: PROPVARIANT_0 {
                    Anonymous: ManuallyDrop::new(PROPVARIANT_0_0 {
                        vt: VT_BLOB,
                        wReserved1: 0,
                        wReserved2: 0,
                        wReserved3: 0,
                        Anonymous: PROPVARIANT_0_0_0 {
                            blob: BLOB {
                                cbSize: std::mem::size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
                                pBlobData: &params as *const AUDIOCLIENT_ACTIVATION_PARAMS as *mut u8,
                            },
                        },
                    }),
                },
            };
            let (done, completed) = mpsc::sync_channel(1);
            let handler: IActivateAudioInterfaceCompletionHandler = ActivationDone { done }.into();
            let operation = ActivateAudioInterfaceAsync(
                VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
                &IAudioClient::IID,
                Some(&prop as *const PROPVARIANT),
                &handler,
            )?;
            completed
                .recv_timeout(Duration::from_secs(2))
                .map_err(|_| anyhow::anyhow!("activation did not complete within 2 s"))?;
            let mut activate_result = HRESULT(0);
            let mut activated: Option<IUnknown> = None;
            operation.GetActivateResult(&mut activate_result, &mut activated)?;
            activate_result.ok()?;
            let client: IAudioClient = activated
                .ok_or_else(|| anyhow::anyhow!("activation returned no audio client"))?
                .cast()?;

            let format = WAVEFORMATEX {
                wFormatTag: 3, // WAVE_FORMAT_IEEE_FLOAT; its constant needs Win32_Media_Multimedia
                nChannels: 1,
                nSamplesPerSec: sample_rate,
                nAvgBytesPerSec: sample_rate * 4,
                nBlockAlign: 4,
                wBitsPerSample: 32,
                cbSize: 0,
            };
            client.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_LOOPBACK
                    | AUDCLNT_STREAMFLAGS_EVENTCALLBACK
                    | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
                    | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                200_000, // 20 ms, as in Microsoft's ApplicationLoopback sample
                0,
                &format,
                None,
            )?;
            let capture: IAudioCaptureClient = client.GetService()?;
            let event = CreateEventW(None, FALSE, FALSE, PCWSTR::null())?;
            let started = match client.SetEventHandle(event) {
                Ok(()) => client.Start(),
                Err(e) => Err(e),
            };
            if let Err(e) = started {
                let _ = CloseHandle(event);
                return Err(e.into());
            }
            Ok(Self { client, capture, event, sample_rate })
        }
    }

    /// On a timeout it asks the stream for its packet size, so a stream that
    /// died (it raises no events either) still reaches `read` and its errors.
    fn wait(&self, ms: u32) -> bool {
        unsafe {
            WaitForSingleObject(self.event, ms) == WAIT_OBJECT_0
                || self.capture.GetNextPacketSize().is_err()
        }
    }

    fn read(&self, out: &mut Vec<f32>) -> Result<()> {
        unsafe {
            while self.capture.GetNextPacketSize()? > 0 {
                let mut data: *mut u8 = std::ptr::null_mut();
                let (mut frames, mut flags) = (0u32, 0u32);
                self.capture.GetBuffer(&mut data, &mut frames, &mut flags, None, None)?;
                if data.is_null() || flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32) != 0 {
                    out.resize(out.len() + frames as usize, 0.0);
                } else {
                    // Mono f32 is 4 bytes a frame; read without assuming alignment.
                    let bytes = std::slice::from_raw_parts(data, frames as usize * 4);
                    out.extend(bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])));
                }
                self.capture.ReleaseBuffer(frames)?;
            }
        }
        Ok(())
    }

    fn stop(&self) {
        unsafe {
            let _ = self.client.Stop();
        }
    }
}

impl Drop for ProcessLoopback {
    fn drop(&mut self) {
        unsafe {
            let _ = self.client.Stop();
            let _ = CloseHandle(self.event);
        }
    }
}

// Implement Drop to stop the thread
impl Drop for SpeakerStream {
    fn drop(&mut self) {
        if let Ok(mut state) = self.waker_state.lock() {
            state.shutdown = true;
        }
        if let Some(handle) = self.capture_thread.take() {
            let _ = handle.join();
        }
    }
}
