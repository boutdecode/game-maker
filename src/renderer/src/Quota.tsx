import { useCallback, useEffect, useState } from 'react';
import type { Quota as QuotaData } from '../../shared/api';

interface Props {
  onClose: () => void;
  onError: (error: unknown) => void;
}

const reset = (iso: string | null) => iso
  ? `se réinitialise le ${new Date(iso).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
  : '';

export function Quota({ onClose, onError }: Props) {
  const [quota, setQuota] = useState<QuotaData | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    window.gm.quota().then(setQuota).catch(onError).finally(() => setLoading(false));
  }, [onError]);

  useEffect(load, [load]);

  return (
    <div className="overlay" onKeyDown={(event) => event.key === 'Escape' && onClose()}>
      <div className="dialog" role="dialog" aria-label="Quota Claude">
        <h2>Quota Claude{quota?.plan ? ` · ${quota.plan}` : ''}</h2>
        {loading && <p className="muted">Lecture du quota…</p>}
        {!loading && quota && !quota.available && (
          <p className="muted">Aucune limite de forfait : la connexion utilise une clé API ou la Console, pas un abonnement claude.ai.</p>
        )}
        {!loading && quota?.available && quota.windows.length === 0 && <p className="muted">Aucune fenêtre de quota renvoyée.</p>}
        {!loading && quota?.windows.map((w) => (
          <div className="quota" key={w.id}>
            <div className="row"><strong>{w.label}</strong><span>{Math.round(w.percent)} % utilisé</span></div>
            <div className="meter" role="progressbar" aria-label={w.label} aria-valuenow={Math.round(w.percent)} aria-valuemin={0} aria-valuemax={100}>
              <span className={w.percent >= 90 ? 'high' : ''} style={{ width: `${w.percent}%` }} />
            </div>
            <span className="muted">{reset(w.resetsAt)}</span>
          </div>
        ))}
        <div className="row end">
          <button type="button" disabled={loading} onClick={load}>Actualiser</button>
          <button type="button" autoFocus onClick={onClose}>Fermer</button>
        </div>
      </div>
    </div>
  );
}
