// "Mute all sounds" toggle. Always visible (also in clean/capture-free demo mode), keyboard M.
import { useEffect, useState } from 'react';
import { audio, setMuted, syncMuteFromEngine } from './audio';

export function useMuted() {
  const [m, setM] = useState(audio.muted);
  useEffect(() => audio.onChange(setM) as () => void, []);
  return m;
}

export function MuteToggle({ compact }: { compact?: boolean }) {
  const muted = useMuted();
  useEffect(() => {
    void syncMuteFromEngine();
    const k = (e: KeyboardEvent) => {
      if ((e.key === 'm' || e.key === 'M') && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLSelectElement)) setMuted(!audio.muted);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  return (
    <button
      type="button"
      className={`mute-toggle ${muted ? 'muted' : ''} ${compact ? 'compact' : ''}`}
      aria-pressed={muted}
      aria-label={muted ? 'All sounds muted. Press to unmute.' : 'Mute all sounds'}
      title="Mute all sounds (M): dashboard, phone, replay and receiver buzzers"
      onClick={() => setMuted(!muted)}
      data-testid="mute-toggle"
    >
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M2 6h3l4-3v10l-4-3H2z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
        {muted
          ? <path d="M11 6l4 4M15 6l-4 4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          : <path d="M11.2 5.6a3.4 3.4 0 0 1 0 4.8M12.9 3.9a5.8 5.8 0 0 1 0 8.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />}
      </svg>
      <span>{muted ? 'SOUND MUTED' : compact ? 'Mute' : 'Mute all sounds'}</span>
    </button>
  );
}
