import { useCallback, useEffect, useRef, useState } from 'react';
import { kindOf } from '../util';
import { AssetList } from './AssetList';
import { AssetView } from './AssetView';
import { categoryOf } from './assets';
import { Iterate } from './Iterate';
import { ModelTools } from './ModelTools';
import { PixelEditor } from './PixelEditor';
import { SoundEditor } from './SoundEditor';
import { Variants } from './Variants';
import type { SettingsTab } from '../Settings';
import { EMPTY_STYLE, styleNote } from '../../../core/assets/style';
import type { AssetStyle, RoleId } from '../../../shared/api';
import { AssetSet } from './AssetSet';
import { Sheet } from './Sheet';
import { Style } from './Style';

interface Props {
  projectId: string;
  paths: string[];
  version: number;
  /** Asset ouvert à l'entrée du studio. */
  initial: string | null;
  /** Onglets de chat qui ont une demande en cours. */
  working: ReadonlySet<string>;
  /** Un agent travaille dans le projet. */
  locked: boolean;
  onAsk: (file: string, request: string) => Promise<string>;
  /** Demande sans asset précis (jeu d'assets), dans un nouvel onglet. */
  onAskNew: (role: RoleId, request: string) => Promise<void>;
  onShowChat: (file: string) => void;
  onCreate: () => void;
  onSettings: (tab: SettingsTab) => void;
  /** Retouche manuelle non enregistrée : le studio ne se quitte pas sans confirmation. */
  onDirty: (dirty: boolean) => void;
  onError: (error: unknown) => void;
}

/** Ce que permet l'édition manuelle de ce format, ou null. */
function editor(file: string): string | null {
  if (/\.png$/i.test(file)) return 'Éditeur de pixels';
  if (/\.wav$/i.test(file)) return 'Éditeur de son';
  if (/\.(gltf|glb|fbx)$/i.test(file)) return 'Statistiques et transformations par Blender';
  return null;
}

/** Espace plein écran des assets : liste, grande vue et itérations. */
export function AssetStudio({ projectId, paths, version, initial, working, locked, onAsk, onAskNew, onShowChat, onCreate, onSettings, onDirty, onError }: Props) {
  const [panel, setPanel] = useState<'iterate' | 'variants'>('iterate');
  /** Outil affiché à la place de l'asset. */
  const [tool, setTool] = useState<'style' | 'sheet' | 'set' | null>(null);
  const [style, setStyle] = useState<AssetStyle>(EMPTY_STYLE);
  const [file, setFile] = useState<string | null>(initial);
  const [editing, setEditing] = useState(false);
  const dirty = useRef(false);
  const markDirty = useCallback((value: boolean) => { dirty.current = value; onDirty(value); }, [onDirty]);
  /** Quitte l'édition en cours, après confirmation si elle n'est pas enregistrée. */
  const leave = () => {
    if (dirty.current && !window.confirm('Abandonner les retouches non enregistrées ?')) return false;
    markDirty(false);
    return true;
  };
  const select = (next: string) => {
    if ((next === file && !tool) || !leave()) return;
    setTool(null);
    if (next !== file) setEditing(false);
    setFile(next);
  };
  const openTool = (next: 'style' | 'sheet' | 'set') => {
    if (!leave()) return;
    setEditing(false);
    setTool((current) => (current === next ? null : next));
  };

  useEffect(() => {
    let stale = false;
    window.gm.getStyle().then((value) => !stale && setStyle(value)).catch(onError);
    return () => { stale = true; };
  }, [version, onError]);

  /** Le style du projet est rappelé à l'agent dans chaque demande du studio. */
  const withStyle = (request: string) => [request, styleNote(style)].filter(Boolean).join('\n\n');
  /** Version comparée et sa copie dans le projet. */
  const [compared, setCompared] = useState<{ hash: string; path: string } | null>(null);
  /** Onglet de chat de chaque asset, connu après une première demande. */
  const [chats, setChats] = useState<Record<string, string>>({});

  // Un asset supprimé ou déplacé disparaît de la vue.
  useEffect(() => {
    if (file && paths.length && !paths.includes(file)) { setFile(null); setEditing(false); markDirty(false); }
  }, [paths, file, markDirty]);
  useEffect(() => setCompared(null), [file]);
  useEffect(() => { if (editing) setCompared(null); }, [editing]);

  const compare = (hash: string | null) => {
    if (!file || !hash) { setCompared(null); return; }
    window.gm.assetVersion(file, hash).then((path) => setCompared({ hash, path })).catch(onError);
  };

  const ask = async (request: string) => {
    if (!file) return;
    const chat = await onAsk(file, withStyle(request));
    setChats((current) => ({ ...current, [file]: chat }));
  };

  const busy = Boolean(file && chats[file] && working.has(chats[file]!));

  return (
    <div className="asset-studio">
      <AssetList paths={paths} selected={file} version={version} onSelect={select} onCreate={onCreate} tool={tool} onTool={openTool} />
      <section className="asset-stage">
        {tool === 'style' && <Style style={style} file={file} onSave={async (next) => setStyle(await window.gm.saveStyle(next))} onError={onError} />}
        {tool === 'sheet' && <Sheet key={file ?? ''} paths={paths} file={file} version={version} locked={locked} onDone={(done) => { setTool(null); setFile(done); }} onError={onError} />}
        {tool === 'set' && (
          <AssetSet projectId={projectId} paths={paths} version={version} locked={locked}
            onAskNew={(role, request) => onAskNew(role, withStyle(request))} onOpen={(target) => { setTool(null); setFile(target); }} onError={onError} />
        )}
        {!tool && !file && <p className="muted pad">Choisissez un asset, ou créez-en un.</p>}
        {!tool && file && (
          <>
            <div className="bar">
              <code>{file}</code>
              {editor(file) && (
                <span className="row toggle">
                  <button className={editing ? '' : 'selected'} aria-pressed={!editing} onClick={() => editing && leave() && setEditing(false)}>Aperçu</button>
                  <button className={editing ? 'selected' : ''} aria-pressed={editing} title={editor(file)!} onClick={() => setEditing(true)}>Éditer</button>
                </span>
              )}
            </div>
            {editing && kindOf(file) === 'image' && (
              <PixelEditor key={file} file={file} version={version} tiled={categoryOf(file) === 'textures'} stylePalette={style.palette} locked={locked}
                onDirty={markDirty} onSaved={() => markDirty(false)} onError={onError} />
            )}
            {editing && kindOf(file) === 'sound' && (
              <SoundEditor key={file} file={file} locked={locked} onDirty={markDirty} onSaved={() => markDirty(false)} onError={onError} />
            )}
            {editing && kindOf(file) === 'model' && (
              <div className="model-edit">
                <AssetView key={file} file={file} version={version} />
                <ModelTools file={file} version={version} locked={locked} onError={onError} />
              </div>
            )}
            {!editing && (
              <div className={compared ? 'asset-compare' : 'asset-single'}>
                {compared && <AssetView key={compared.path} file={compared.path} version={version} label={`Version ${compared.hash.slice(0, 7)}`} />}
                <AssetView key={file} file={file} version={version} label={compared ? 'Actuelle' : undefined} />
              </div>
            )}
          </>
        )}
      </section>
      <aside className="asset-side">
        {tool && <p className="muted pad">{tool === 'style' ? 'Le style s’applique aux prochaines demandes et variantes du studio.' : tool === 'sheet' ? 'La planche créée s’ouvre ensuite dans le studio.' : 'Chaque asset du jeu garde la variante choisie ; « Ouvrir » l’affiche ensuite.'}</p>}
        {!tool && file && (
          <nav className="tabs">
            <button className={panel === 'iterate' ? 'selected' : ''} onClick={() => setPanel('iterate')}>Retouches</button>
            <button className={panel === 'variants' ? 'selected' : ''} onClick={() => setPanel('variants')}>Variantes</button>
          </nav>
        )}
        {!tool && file && panel === 'iterate' && (
          <Iterate key={file} file={file} version={version} compared={compared?.hash ?? null} onCompare={compare}
            working={busy} locked={locked} onAsk={ask} onShowChat={() => onShowChat(file)} onError={onError} />
        )}
        {!tool && file && panel === 'variants' && (
          <Variants key={file} file={file} version={version} working={busy} locked={locked} onAsk={ask} onSettings={onSettings} onError={onError} />
        )}
        {!tool && !file && <p className="muted pad">Les retouches, les versions et les variantes de l’asset s’affichent ici.</p>}
      </aside>
    </div>
  );
}
