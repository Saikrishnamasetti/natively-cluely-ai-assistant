// Launcher › "Resume & JD": the resume and job description the AI grounds
// its live answers in. Loaded before a session (a file, or pasted text) and
// kept until changed, so every later session uses them too. Kept as named
// profiles, one per job; the selected profile is the one answers use. Main
// stores the text (services/SessionContext.ts) and adds the selected profile to
// every answer's system prompt while "Use in answers" is on. Free; independent
// of premium Profile Intelligence. Text is extracted on this machine.
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Briefcase, Check, ClipboardPaste, FileText, MessageSquareQuote, Plus, Upload, X } from 'lucide-react';
import { useT } from '../i18n';
import type { SessionContextInfo, SessionContextKind as Kind, SessionContextProfileAction, SessionContextResult } from '../types/electron';

const KINDS: readonly Kind[] = ['resume', 'answers', 'jd'];
const TITLE: Record<Kind, string> = { resume: 'Resume', jd: 'Job description', answers: 'Prepared answers' };
const ICON: Record<Kind, typeof FileText> = { resume: FileText, jd: Briefcase, answers: MessageSquareQuote };
const PLACEHOLDER: Record<Kind, string> = {
    resume: 'Paste your resume here…',
    jd: 'Paste the job description here…',
    answers: 'Write the answers you want to give, in your own words. For example:\n\nQ: Tell me about yourself\nA: I’ve spent the last few years…\n\nQ: Why are you leaving your current job?\nA: …',
};

interface Props {
    open: boolean;
    onClose: () => void;
    /** Told after every change, so the launcher pill can show what is loaded. */
    onChange?: (info: SessionContextInfo) => void;
}

const SlotCard: React.FC<{
    kind: Kind;
    info: SessionContextInfo;
    busy: boolean;
    error: string | null;
    onUpload: (kind: Kind) => void;
    onSaveText: (kind: Kind, text: string) => void;
    onClear: (kind: Kind) => void;
}> = ({ kind, info, busy, error, onUpload, onSaveText, onClear }) => {
    const t = useT();
    const slot = info[kind];
    const limit = info.limits[kind];
    const [pasting, setPasting] = useState(false);
    const [draft, setDraft] = useState(slot.text);
    useEffect(() => { if (!pasting) setDraft(slot.text); }, [slot.text, pasting]);

    const title = t(TITLE[kind]);
    const Icon = ICON[kind];
    const loaded = slot.chars > 0;

    return (
        <div className="rounded-xl border border-border-subtle bg-bg-secondary p-3.5">
            <div className="flex items-center gap-2.5">
                <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${loaded ? 'bg-emerald-500/15 text-emerald-500' : 'bg-bg-elevated text-text-secondary'}`}>
                    {loaded ? <Check size={16} /> : <Icon size={16} />}
                </div>
                <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-text-primary">{title}</div>
                    <div className="text-xs text-text-tertiary truncate">
                        {loaded
                            ? `${slot.fileName || t('Pasted text')} · ${slot.chars.toLocaleString()} ${t('characters')}`
                            : t('Not added')}
                    </div>
                </div>
                {loaded && (
                    <button
                        onClick={() => onClear(kind)}
                        disabled={busy}
                        className="text-xs text-text-tertiary hover:text-red-400 px-2 py-1 rounded-md transition-colors disabled:opacity-50"
                    >
                        {t('Remove')}
                    </button>
                )}
            </div>

            <div className="flex gap-2 mt-3">
                <button
                    onClick={() => onUpload(kind)}
                    disabled={busy}
                    className="flex-1 flex items-center justify-center gap-1.5 text-xs font-medium rounded-lg px-3 py-2 bg-bg-elevated border border-border-subtle text-text-primary hover:border-accent-primary/50 transition-colors disabled:opacity-50"
                >
                    <Upload size={13} />
                    {busy ? t('Reading…') : loaded ? t('Replace file') : t('Upload PDF, DOCX or TXT')}
                </button>
                <button
                    onClick={() => setPasting((p) => !p)}
                    disabled={busy}
                    aria-pressed={pasting}
                    className="flex items-center justify-center gap-1.5 text-xs font-medium rounded-lg px-3 py-2 bg-bg-elevated border border-border-subtle text-text-primary hover:border-accent-primary/50 transition-colors disabled:opacity-50"
                >
                    <ClipboardPaste size={13} />
                    {pasting ? t('Close') : loaded ? t('Edit text') : t('Paste text')}
                </button>
            </div>

            {pasting && (
                <div className="mt-2.5">
                    <textarea
                        aria-label={title}
                        value={draft}
                        maxLength={limit}
                        onChange={(e) => setDraft(e.target.value.slice(0, limit))}
                        placeholder={t(PLACEHOLDER[kind])}
                        className="block w-full h-40 resize-y rounded-lg bg-bg-elevated border border-border-subtle px-3 py-2 text-xs leading-relaxed text-text-primary placeholder:text-text-tertiary focus:outline-none focus:border-accent-primary/60"
                    />
                    <div className="flex items-center justify-between mt-1.5">
                        <span className="text-[11px] text-text-tertiary">{draft.length.toLocaleString()} / {limit.toLocaleString()}</span>
                        <button
                            onClick={() => { onSaveText(kind, draft); setPasting(false); }}
                            disabled={busy || draft.trim() === slot.text}
                            className="text-xs font-medium rounded-md px-3 py-1.5 bg-accent-primary text-white disabled:opacity-40"
                        >
                            {t('Save')}
                        </button>
                    </div>
                </div>
            )}

            {error && <div className="mt-2 text-xs text-red-400">{error}</div>}
        </div>
    );
};

/** Profiles as plain buttons: a native select's popup, like a title tooltip, opens its own OS
 *  window outside content protection and would show in a screen share (see overlay/ReadAloudPanel.tsx). */
const ProfileBar: React.FC<{
    info: SessionContextInfo;
    busy: boolean;
    error: string | null;
    onAction: (action: SessionContextProfileAction, id?: string, name?: string) => void;
}> = ({ info, busy, error, onAction }) => {
    const t = useT();
    const [mode, setMode] = useState<'idle' | 'create' | 'rename' | 'delete'>('idle');
    const [name, setName] = useState('');
    // A rename or delete open for one profile must not act on the next one picked.
    useEffect(() => setMode('idle'), [info.activeProfileId]);
    const active = info.profiles.find((p) => p.id === info.activeProfileId);
    const quiet = 'text-xs px-2.5 py-1.5 rounded-md text-text-secondary hover:text-text-primary transition-colors disabled:opacity-50';

    return (
        <div className="mt-4">
            <div className="text-xs font-medium text-text-secondary mb-1.5">{t('Profile used in answers')}</div>
            <div className="flex flex-wrap gap-1.5">
                {info.profiles.map((p) => {
                    const on = p.id === info.activeProfileId;
                    return (
                        <button
                            key={p.id}
                            onClick={() => { if (!on) onAction('select', p.id); }}
                            disabled={busy}
                            aria-pressed={on}
                            className={`max-w-[220px] truncate text-xs font-medium rounded-full px-3 py-1.5 border transition-colors disabled:opacity-50 ${
                                on ? 'bg-accent-primary/15 border-accent-primary/60 text-text-primary' : 'bg-bg-secondary border-border-subtle text-text-secondary hover:text-text-primary'
                            }`}
                        >
                            {p.name}
                        </button>
                    );
                })}
                <button
                    onClick={() => { setName(''); setMode('create'); }}
                    disabled={busy}
                    className="flex items-center gap-1 text-xs font-medium rounded-full px-3 py-1.5 border border-dashed border-border-subtle text-text-secondary hover:text-text-primary transition-colors disabled:opacity-50"
                >
                    <Plus size={12} />
                    {t('New profile')}
                </button>
            </div>

            {mode === 'idle' && (
                <div className="flex gap-1 mt-1.5 -ml-2.5">
                    <button onClick={() => { setName(active?.name ?? ''); setMode('rename'); }} disabled={busy} className={quiet}>{t('Rename')}</button>
                    {info.profiles.length > 1 && (
                        <button onClick={() => setMode('delete')} disabled={busy} className="text-xs px-2.5 py-1.5 rounded-md text-text-secondary hover:text-red-400 transition-colors disabled:opacity-50">
                            {t('Delete')}
                        </button>
                    )}
                </div>
            )}

            {mode === 'delete' && (
                <div className="mt-2 rounded-lg border border-red-500/30 bg-red-500/5 p-3 text-xs">
                    <div className="font-medium text-text-primary truncate">“{active?.name}”</div>
                    <div className="text-text-secondary mt-0.5">{t('Delete this profile? Its resume, job description and prepared answers are removed from this device.')}</div>
                    <div className="flex justify-end gap-2 mt-2.5">
                        <button onClick={() => setMode('idle')} className={quiet}>{t('Cancel')}</button>
                        <button
                            onClick={() => { setMode('idle'); onAction('delete', info.activeProfileId); }}
                            disabled={busy}
                            className="text-xs font-medium px-3 py-1.5 rounded-md bg-red-500/15 text-red-400 border border-red-500/30 hover:bg-red-500/25 transition-colors disabled:opacity-50"
                        >
                            {t('Delete')}
                        </button>
                    </div>
                </div>
            )}

            {(mode === 'create' || mode === 'rename') && (
                <form
                    className="flex gap-2 mt-2"
                    onSubmit={(e) => { e.preventDefault(); setMode('idle'); onAction(mode, mode === 'rename' ? info.activeProfileId : undefined, name); }}
                >
                    <input
                        autoFocus
                        aria-label={t('Profile name')}
                        value={name}
                        maxLength={40}
                        onChange={(e) => setName(e.target.value)}
                        placeholder={t('Name, e.g. Acme security manager')}
                        className="flex-1 min-w-0 rounded-lg bg-bg-secondary border border-border-subtle px-3 py-1.5 text-xs text-text-primary placeholder:text-text-tertiary focus:outline-none focus:border-accent-primary/60"
                    />
                    <button type="button" onClick={() => setMode('idle')} className={quiet}>{t('Cancel')}</button>
                    <button type="submit" disabled={busy || !name.trim()} className="text-xs font-medium rounded-md px-3 py-1.5 bg-accent-primary text-white disabled:opacity-40">
                        {mode === 'create' ? t('Create') : t('Save')}
                    </button>
                </form>
            )}

            {error && <div className="mt-2 text-xs text-red-400">{error}</div>}
        </div>
    );
};

export const SessionContextModal: React.FC<Props> = ({ open, onClose, onChange }) => {
    const t = useT();
    const [info, setInfo] = useState<SessionContextInfo | null>(null);
    const [busy, setBusy] = useState<Kind | 'toggle' | 'profile' | null>(null);
    const [errors, setErrors] = useState<Record<Kind | 'profile', string | null>>({ resume: null, jd: null, answers: null, profile: null });
    const live = useRef(true);
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;

    useEffect(() => {
        live.current = true;
        return () => { live.current = false; };
    }, []);

    useEffect(() => {
        if (!open) return;
        void window.electronAPI?.sessionContextGet?.()
            .then((r) => { if (live.current && r) setInfo(r); })
            .catch(() => {});
    }, [open]);

    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open, onClose]);

    const apply = async (kind: Kind | 'toggle' | 'profile', call: () => Promise<SessionContextResult> | undefined) => {
        setBusy(kind);
        if (kind !== 'toggle') setErrors((e) => ({ ...e, [kind]: null }));
        try {
            const res = await call();
            if (!live.current || !res) return;
            if (res.success) {
                const { success: _ok, ...next } = res;
                setInfo(next);
                onChangeRef.current?.(next);
            } else if (!res.cancelled && kind !== 'toggle') {
                const message = res.error === 'settings_store_degraded'
                    ? t('Could not save. The settings file is unavailable this session.')
                    : res.error || t('Something went wrong.');
                setErrors((e) => ({ ...e, [kind]: message }));
            }
        } catch {
            if (live.current && kind !== 'toggle') setErrors((e) => ({ ...e, [kind]: t('Something went wrong.') }));
        } finally {
            if (live.current) setBusy(null);
        }
    };

    if (!open || typeof document === 'undefined') return null;
    const api = window.electronAPI;

    return createPortal(
        <div
            className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
            onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
        >
            <div role="dialog" aria-modal="true" aria-label={t('Resume & job description')} className="w-full max-w-[480px] max-h-[90vh] overflow-y-auto rounded-2xl border border-border-subtle bg-bg-elevated shadow-2xl p-5">
                <div className="flex items-start justify-between gap-3">
                    <div>
                        <h2 className="text-base font-semibold text-text-primary">{t('Resume & job description')}</h2>
                        <p className="text-xs text-text-secondary mt-1 leading-relaxed">
                            {t('Answers are written from your resume and your prepared answers, and tailored to the job. Keep one profile per job: every session uses the selected one until you pick another. Kept on this device.')}
                        </p>
                    </div>
                    <button onClick={onClose} aria-label={t('Close')} className="p-1 rounded-md text-text-tertiary hover:text-text-primary">
                        <X size={16} />
                    </button>
                </div>

                {!info ? (
                    <div className="py-10 text-center text-xs text-text-tertiary">{t('Loading…')}</div>
                ) : (
                    <>
                        <ProfileBar
                            info={info}
                            busy={busy !== null}
                            error={errors.profile}
                            onAction={(action, id, name) => apply('profile', () => api?.sessionContextProfile?.(action, id, name))}
                        />
                        <div className="flex flex-col gap-3 mt-4">
                            {KINDS.map((kind) => (
                                <SlotCard
                                    // Per profile: an open edit's draft must not be saved into the next profile picked.
                                    key={`${info.activeProfileId}:${kind}`}
                                    kind={kind}
                                    info={info}
                                    busy={busy === kind}
                                    error={errors[kind]}
                                    onUpload={(k) => apply(k, () => api?.sessionContextUpload?.(k))}
                                    onSaveText={(k, text) => apply(k, () => api?.sessionContextSetText?.(k, text))}
                                    onClear={(k) => apply(k, () => api?.sessionContextClear?.(k))}
                                />
                            ))}
                        </div>

                        <div className="flex items-center justify-between mt-4 pt-4 border-t border-border-subtle">
                            <div>
                                <div className="text-sm font-medium text-text-primary">{t('Use in answers')}</div>
                                <div className="text-xs text-text-tertiary">{t('Turn off to answer without them, without removing them.')}</div>
                            </div>
                            <button
                                role="switch"
                                aria-checked={info.enabled}
                                aria-label={t('Use in answers')}
                                disabled={busy === 'toggle'}
                                onClick={() => apply('toggle', () => api?.sessionContextSetEnabled?.(!info.enabled))}
                                data-on={String(info.enabled)}
                                className="t-toggle t-toggle-sm shrink-0"
                            >
                                <span className="t-toggle-thumb" aria-hidden="true" />
                            </button>
                        </div>
                    </>
                )}
            </div>
        </div>,
        document.body,
    );
};

export default SessionContextModal;
