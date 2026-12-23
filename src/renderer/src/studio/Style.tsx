import { useEffect, useState } from 'react';
import type { AssetStyle } from '../../../shared/api';
import { assetUrl, kindOf } from '../util';
import { fileName } from './assets';
import { loadPixels } from './image';
import { palette } from './pixels';

interface Props {
  style: AssetStyle;
  /** Asset ouvert : sa palette peut devenir celle du style. */
  file: string | null;
  onSave: (style: AssetStyle) => Promise<void>;
  onError: (error: unknown) => void;
}

/** Style partagé des assets : palette, prompt, références et taille des sprites. */
export function Style({ style, file, onSave, onError }: Props) {
  const [draft, setDraft] = useState(style);
  const [color, setColor] = useState('#ffffff');
  const [saving, setSaving] = useState(false);
  useEffect(() => setDraft(style), [style]);
  const changed = JSON.stringify(draft) !== JSON.stringify(style);
  const set = (patch: Partial<AssetStyle>) => setDraft((current) => ({ ...current, ...patch }));

  const fromAsset = async () => {
    if (!file) return;
    try {
      const colors = palette(await loadPixels(file), 32);
      set({ palette: [...new Set([...draft.palette, ...colors])].slice(0, 64) });
    } catch (error) {
      onError(error);
    }
  };

  const addReference = async () => {
    try {
      const files = await window.gm.pickAssets();
      const added: string[] = [];
      for (const picked of files) added.push(await window.gm.importReference(picked));
      if (added.length) set({ references: [...draft.references, ...added] });
    } catch (error) {
      onError(error);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      await onSave(draft);
    } catch (error) {
      onError(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="studio-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <h2>Style des assets</h2>
      <p className="muted">Enregistré dans <code>assets/source/style.json</code>. Il complète les prompts ComfyUI, est rappelé aux agents dans les demandes du studio et propose sa palette dans l’éditeur de pixels.</p>
      <fieldset>
        <legend>Palette</legend>
        <div className="swatches wide">
          {draft.palette.map((hex) => (
            <button key={hex} type="button" className="swatch" style={{ background: hex }} title={`Retirer ${hex}`} aria-label={`Retirer ${hex}`}
              onClick={() => set({ palette: draft.palette.filter((other) => other !== hex) })} />
          ))}
        </div>
        <div className="row">
          <input type="color" aria-label="Couleur à ajouter" value={color} onChange={(e) => setColor(e.target.value)} />
          <button type="button" onClick={() => set({ palette: [...new Set([...draft.palette, color.toLowerCase()])] })}>Ajouter</button>
          {file && kindOf(file) === 'image' && /\.png$/i.test(file) && <button type="button" onClick={() => void fromAsset()}>Tirer de {fileName(file)}</button>}
          {draft.palette.length > 0 && <button type="button" className="link" onClick={() => set({ palette: [] })}>Vider</button>}
        </div>
        <p className="muted">Un clic sur une couleur la retire.</p>
      </fieldset>
      <label>Style pour les prompts (en anglais)
        <textarea rows={3} placeholder="low poly, PS1 style, flat shading, muted colors…" value={draft.prompt} onChange={(e) => set({ prompt: e.target.value })} />
      </label>
      <label className="inline">Taille des sprites
        <input type="number" min={4} max={2048} placeholder="libre" value={draft.spriteSize ?? ''}
          onChange={(e) => set({ spriteSize: e.target.value ? Math.round(Number(e.target.value)) : undefined })} /> px
      </label>
      <fieldset>
        <legend>Images de référence</legend>
        <ul className="references">
          {draft.references.map((reference) => (
            <li key={reference}>
              <img src={assetUrl('project', reference)} alt={fileName(reference)} />
              <span className="muted">{fileName(reference)}</span>
              <button type="button" className="link" onClick={() => set({ references: draft.references.filter((other) => other !== reference) })}>Retirer</button>
            </li>
          ))}
        </ul>
        <div className="row"><button type="button" onClick={() => void addReference()}>Ajouter des images…</button></div>
      </fieldset>
      <div className="row end">
        <button type="button" disabled={!changed} onClick={() => setDraft(style)}>Annuler</button>
        <button className="primary" disabled={!changed || saving}>{saving ? 'Enregistrement…' : 'Enregistrer le style'}</button>
      </div>
    </form>
  );
}
