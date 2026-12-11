import React from 'react';
import { Download, FolderOpen, Play, RotateCcw } from 'lucide-react';
import { READ_ALOUD_RATE_MAX, READ_ALOUD_RATE_MIN, type ReadAloud, type ReadAloudEngine } from './useReadAloud';
import { isOnlineVoice } from '../../lib/readAloudVoices.mjs';

/**
 * Engine, voice, speed and preview for read-aloud, shown under the overlay's
 * bottom row. In the flow rather than floating: the overlay window is sized to
 * its content, so a floating popover would be clipped. Plain buttons instead of
 * a <select>, and no title tooltips: both open their own OS window, which sits
 * outside the overlay's content protection and would show in a screen share.
 */
export function ReadAloudPanel({ readAloud, t }: { readAloud: ReadAloud; t: (s: string) => string }) {
  const { voices, voice, setVoice, rate, setRate, preview, engine, setEngine, natural } = readAloud;
  const primary = (tag?: string) => (tag || '').split(/[-_]/)[0].toLowerCase();
  // The voices for the chosen voice's language; all of them when that leaves too few.
  const sameLang = voices.filter((v) => primary(v.lang) === primary(voice?.lang ?? 'en'));
  const shown = sameLang.length >= 2 ? sameLang : voices;
  const showNatural = !!natural; // null outside Electron: only the system voice exists there

  const engineButton = (value: ReadAloudEngine, label: string) => (
    <button
      role="radio"
      aria-checked={engine === value}
      onClick={() => setEngine(value)}
      className={`flex-1 h-[24px] px-2 rounded-[8px] text-[11.5px] transition-colors duration-100 ${
        engine === value ? 'overlay-text-primary bg-[var(--overlay-control-hover-bg)]' : 'overlay-text-muted hover:bg-[var(--overlay-control-bg)]'
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="mt-2 rounded-[12px] border p-2 flex flex-col gap-2 overlay-subtle-surface">
      {showNatural && (
        <div role="radiogroup" aria-label={t('Voice engine')} className="flex gap-1">
          {engineButton('natural', `${t('Natural')} (${natural.voiceName})`)}
          {engineButton('system', t('System voices'))}
        </div>
      )}

      {showNatural && engine === 'natural' ? (
        <NaturalVoiceStatus readAloud={readAloud} t={t} />
      ) : (
        <div role="radiogroup" aria-label={t('Voice')} className="max-h-[104px] overflow-y-auto overscroll-contain flex flex-col gap-0.5">
          {shown.length === 0 && (
            <div className="text-[11px] px-1.5 overlay-text-muted">{t('No voices found on this device.')}</div>
          )}
          {shown.map((v) => {
            const selected = v.voiceURI === voice?.voiceURI;
            return (
              <button
                key={v.voiceURI}
                role="radio"
                aria-checked={selected}
                onClick={() => setVoice(v.voiceURI)}
                className={`w-full h-[24px] px-2 rounded-[8px] text-left text-[11.5px] truncate transition-colors duration-100 ${
                  selected ? 'overlay-text-primary bg-[var(--overlay-control-hover-bg)]' : 'overlay-text-muted hover:bg-[var(--overlay-control-bg)]'
                }`}
              >
                {v.name}
                {isOnlineVoice(v) && <span className="opacity-70"> · {t('online: sends text to the cloud')}</span>}
              </button>
            );
          })}
        </div>
      )}

      <div className="flex items-center gap-2 px-1">
        <label htmlFor="read-aloud-rate" className="text-[11px] shrink-0 overlay-text-muted">{t('Speed')}</label>
        <input
          id="read-aloud-rate"
          type="range"
          min={READ_ALOUD_RATE_MIN}
          max={READ_ALOUD_RATE_MAX}
          step={0.05}
          value={rate}
          onChange={(e) => setRate(Number(e.target.value))}
          className="flex-1 min-w-0 accent-[#007AFF]"
        />
        <span className="text-[11px] tabular-nums w-9 text-right overlay-text-muted">{rate.toFixed(2)}×</span>
        <PanelButton onClick={preview} icon={<Play className="w-3 h-3" />} label={t('Preview')} />
      </div>
    </div>
  );
}

function PanelButton({ onClick, icon, label, disabled }: { onClick: () => void; icon: React.ReactNode; label: string; disabled?: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="h-[24px] px-2 shrink-0 rounded-[8px] flex items-center gap-1 text-[11.5px] overlay-text-primary bg-[var(--overlay-control-bg)] hover:bg-[var(--overlay-control-hover-bg)] interaction-press disabled:opacity-50"
    >
      {icon}
      {label}
    </button>
  );
}

/** Where the Natural voice stands, and the one action that moves it on. */
function NaturalVoiceStatus({ readAloud, t }: { readAloud: ReadAloud; t: (s: string) => string }) {
  const { natural, naturalProgress, downloadNatural, chooseNaturalFolder, retryNatural, enabled } = readAloud;
  if (!natural) return null;
  const line = (text: string, tone: 'muted' | 'error' = 'muted') => (
    <div className={`text-[11px] px-1.5 ${tone === 'error' ? 'text-red-400' : 'overlay-text-muted'}`}>{text}</div>
  );
  const mb = Math.round(natural.sizeBytes / 1e6);

  if (!natural.available) return line(`${natural.reason ?? t('The Natural voice is not available here.')} ${t('The system voice is used instead.')}`);

  if (!natural.installed) {
    return (
      <div className="flex flex-col gap-1.5">
        {natural.downloading
          ? line(`${t('Downloading')}… ${Math.round((naturalProgress ?? 0) * 100)}%`)
          : line(`${t('Download once')} (${mb} MB). ${t('It runs on this computer; answers never leave it.')}`)}
        {natural.error && !natural.downloading && line(natural.error, 'error')}
        <div className="flex items-center gap-1.5 px-1">
          <span className="flex-1 min-w-0 truncate text-[10.5px] overlay-text-muted">{t('Saves to')} {natural.dir}</span>
          <PanelButton onClick={chooseNaturalFolder} disabled={natural.downloading} icon={<FolderOpen className="w-3 h-3" />} label={t('Change folder')} />
          <PanelButton onClick={downloadNatural} disabled={natural.downloading} icon={<Download className="w-3 h-3" />} label={t('Download')} />
        </div>
      </div>
    );
  }

  if (natural.engine === 'error') {
    return (
      <div className="flex items-center gap-1.5 px-1">
        <div className="flex-1 min-w-0 text-[11px] text-red-400">{natural.error ?? t('The Natural voice stopped.')} {t('The system voice is used meanwhile.')}</div>
        <PanelButton onClick={retryNatural} icon={<RotateCcw className="w-3 h-3" />} label={t('Retry')} />
      </div>
    );
  }

  const state = natural.engine === 'ready'
    ? t('Ready.')
    : natural.engine === 'starting'
      ? t('Loading…')
      : enabled ? t('Loading…') : t('Loads when read-aloud is on.');
  return (
    <div className="flex items-center gap-1.5 px-1">
      <span className="flex-1 min-w-0 truncate text-[11px] overlay-text-muted">{state} {natural.dir}</span>
      <PanelButton onClick={chooseNaturalFolder} icon={<FolderOpen className="w-3 h-3" />} label={t('Change folder')} />
    </div>
  );
}
