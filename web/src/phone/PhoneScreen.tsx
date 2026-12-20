// The paired phone app. It receives hazard messages from its TruckShield receiver over a SIMULATED
// local bridge (stands in for BLE) and applies the shared phone policy (shared/phone-logic.ts).
import { useEffect, useMemo, useRef } from 'react';
import type { Route } from '@shared/route';
import { initialPhoneState, onBridge, earlierReports, isFresh, type PhoneEffect, type PhoneState, type CachedHazard } from '@shared/phone-logic';
import type { SimView } from '../lib/state';
import type { VehiclePose } from '../lib/feed';
import { fmtClock, fmtDist } from '../lib/geo';
import { NavMap } from './NavMap';
import './phone.css';
import { playChime } from '../lib/audio';

interface Props {
  rx: string;
  view: SimView;
  pose?: VehiclePose;
  route: Route;
  t: number;
  audio?: boolean;
  cache?: CachedHazard[];
  onEffects?: (e: PhoneEffect[], t: number) => void;
}

export function derivePhone(view: SimView, rx: string, cache: CachedHazard[] = []): PhoneState {
  let s = initialPhoneState(cache);
  for (const m of view.bridge[rx]?.history ?? []) s = onBridge(s, m as any, m.tMs ?? m.t).state;
  return s;
}

export function PhoneScreen({ rx, view, pose, route, t, audio, cache, onEffects }: Props) {
  const hist = view.bridge[rx]?.history ?? [];
  const state = useMemo(() => derivePhone(view, rx, cache), [hist.length, rx, view]);
  const seen = useRef(hist.length);
  useEffect(() => {
    // run side effects only for messages that arrived after mount (live)
    if (hist.length < seen.current) seen.current = 0;
    if (hist.length === seen.current) return;
    let s = initialPhoneState(cache);
    const effects: PhoneEffect[] = [];
    // sounds only for messages that are current at render time (no burst of old chimes after a seek)
    hist.forEach((m, i) => { const r = onBridge(s, m as any, m.tMs ?? m.t); s = r.state; if (i >= seen.current && Math.abs(t - (m.t ?? m.tMs)) < 1500) effects.push(...r.effects); });
    seen.current = hist.length;
    if (effects.length) {
      onEffects?.(effects, t);
      if (audio) for (const e of effects) {
        if (e.kind === 'chime') playChime('chime');
        else if (e.kind === 'clear-chime') playChime('clear-chime');
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hist.length]);

  const cell = view.cell[rx] ?? 0;
  const lastMsg = hist[hist.length - 1];
  const act = state.active;
  const v = pose?.v ?? 0;
  const msgT = lastMsg?.tMs ?? t;
  const distNow = act ? Math.max(0, act.distM - (v / 3.6) * Math.max(0, (t - msgT) / 1000)) : 0;
  const ageS = act ? Math.max(0, (t - act.lastBroadcastMs) / 1000) : 0;
  const upload = [...hist].reverse().find((m) => m.type === 'upload');
  const showUpload = upload && t - (upload.tMs ?? upload.t) < 26000 && t >= (upload.tMs ?? upload.t);
  const ended = state.ended && t - state.ended.atMs < 9000 ? state.ended : undefined;
  const earlier = earlierReports(state, t);
  const hazardPos = act ? hist.slice().reverse().find((m) => m.eventId === act.eventId && m.lat) : undefined;
  const c = pose ? route.get(pose.cw) : route.NB;
  const remaining = pose ? c.length - pose.ch : 0;
  const etaMs = pose && v > 3 ? t + (remaining / (v / 3.6)) * 1000 : 0;
  const provisional = act?.state === 'PROVISIONAL';

  return (
    <div className="ph-screen">
      <div className="ph-status">
        <span className="ph-time">{fmtClock(t).slice(0, 5)}</span>
        <span className="ph-island" />
        <span className="ph-sig">
          {cell === 2 ? <><i className="bars"><b /><b /><b /><b /></i>4G</> : cell === 1 ? 'SOS · SMS' : 'No Service'}
          <span className="ph-ble" title="simulated local bridge">TS</span>
        </span>
      </div>

      <div className="ph-map">
        {pose && <NavMap route={route} lon={pose.lon} lat={pose.lat} heading={pose.h} cw={pose.cw} ch={pose.ch} width={393} height={742}
          hazard={hazardPos && act ? { lon: hazardPos.lon!, lat: hazardPos.lat!, fresh: true } : undefined} />}
      </div>

      <div className="ph-maneuver">
        <svg width="34" height="34" viewBox="0 0 34 34"><path d="M17 31 V9 M9 16 L17 7 L25 16" stroke="#ece6d6" strokeWidth="3.4" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
        <div>
          <div className="ph-man-d">{fmtDist(remaining)}</div>
          <div className="ph-man-r">Continue on NH48 toward Tumakuru</div>
        </div>
      </div>

      {act && (
        <div className={`ph-alert ${provisional ? 'prov' : ''}`}>
          <div className="ph-alert-k">{provisional ? 'POSSIBLE STOPPED VEHICLE' : 'STOPPED TRUCK AHEAD'}</div>
          <div className="ph-alert-d"><span>{distNow >= 1000 ? (distNow / 1000).toFixed(2) : Math.round(distNow)}</span><em>{distNow >= 1000 ? 'km' : 'm'}</em></div>
          <div className="ph-alert-l">Left shoulder · your carriageway · unlit</div>
          <div className="ph-alert-adv">Slow down to 40 km/h and keep right</div>
          <div className="ph-alert-src">
            {act.hop > 0 ? `Relayed by ${act.hop} vehicle${act.hop > 1 ? 's' : ''} ahead` : 'Direct from the truck unit'} · broadcast {ageS < 1.5 ? 'now' : `${Math.round(ageS)} s ago`}
            {!isFresh(act.lastBroadcastMs, t) && ' · ageing'}
          </div>
        </div>
      )}
      {!act && ended && (
        <div className="ph-clear">
          <div className="ph-alert-k">{ended.why.startsWith('Hazard cleared') ? 'CLEARED' : 'HAZARD PASSED'}</div>
          <div className="ph-clear-t">{ended.why}</div>
        </div>
      )}
      {!act && !ended && earlier.length > 0 && (
        <div className="ph-earlier">{earlier[0].label}</div>
      )}
      {showUpload && (
        <div className="ph-upload">
          <div className="ph-alert-k">SIGNAL RESTORED</div>
          <div className="ph-clear-t">Queued hazard report delivered to highway patrol · held {Math.round((upload!.heldMs ?? 0) / 1000)} s</div>
        </div>
      )}

      <div className="ph-bottom">
        <div className="ph-speed"><b>{Math.round(v)}</b><span>km/h</span></div>
        <div className="ph-eta">
          <div>{etaMs ? fmtClock(etaMs).slice(0, 5) : '--:--'} <span>arrival</span></div>
          <div className="ph-rx">Receiver {rx} · local bridge (simulated BLE)</div>
        </div>
      </div>
    </div>
  );
}

export function PhoneFrame({ children, scale = 1 }: { children: React.ReactNode; scale?: number }) {
  return (
    <div className="ph-frame" style={{ transform: `scale(${scale})` }}>
      <div className="ph-btn ph-btn-a" /><div className="ph-btn ph-btn-b" /><div className="ph-btn ph-btn-c" /><div className="ph-btn ph-btn-p" />
      <div className="ph-glass">{children}</div>
    </div>
  );
}
