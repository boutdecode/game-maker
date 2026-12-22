import { useEffect, useState } from 'react';
import { AssetList } from './AssetList';
import { AssetView } from './AssetView';
import { Iterate } from './Iterate';

interface Props {
  paths: string[];
  version: number;
  /** Asset ouvert à l'entrée du studio. */
  initial: string | null;
  /** Onglets de chat qui ont une demande en cours. */
  working: ReadonlySet<string>;
  /** Un agent travaille dans le projet. */
  locked: boolean;
  onAsk: (file: string, request: string) => Promise<string>;
  onShowChat: (file: string) => void;
  onCreate: () => void;
  onError: (error: unknown) => void;
}

/** Espace plein écran des assets : liste, grande vue et itérations. */
export function AssetStudio({ paths, version, initial, working, locked, onAsk, onShowChat, onCreate, onError }: Props) {
  const [file, setFile] = useState<string | null>(initial);
  /** Version comparée et sa copie dans le projet. */
  const [compared, setCompared] = useState<{ hash: string; path: string } | null>(null);
  /** Onglet de chat de chaque asset, connu après une première demande. */
  const [chats, setChats] = useState<Record<string, string>>({});

  // Un asset supprimé ou déplacé disparaît de la vue.
  useEffect(() => {
    if (file && paths.length && !paths.includes(file)) setFile(null);
  }, [paths, file]);
  useEffect(() => setCompared(null), [file]);

  const compare = (hash: string | null) => {
    if (!file || !hash) { setCompared(null); return; }
    window.gm.assetVersion(file, hash).then((path) => setCompared({ hash, path })).catch(onError);
  };

  const ask = async (request: string) => {
    if (!file) return;
    const chat = await onAsk(file, request);
    setChats((current) => ({ ...current, [file]: chat }));
  };

  return (
    <div className="asset-studio">
      <AssetList paths={paths} selected={file} version={version} onSelect={setFile} onCreate={onCreate} />
      <section className="asset-stage">
        {!file && <p className="muted pad">Choisissez un asset, ou créez-en un.</p>}
        {file && (
          <>
            <div className="bar"><code>{file}</code></div>
            <div className={compared ? 'asset-compare' : 'asset-single'}>
              {compared && <AssetView key={compared.path} file={compared.path} version={version} label={`Version ${compared.hash.slice(0, 7)}`} />}
              <AssetView key={file} file={file} version={version} label={compared ? 'Actuelle' : undefined} />
            </div>
          </>
        )}
      </section>
      <aside className="asset-side">
        {file
          ? <Iterate key={file} file={file} version={version} compared={compared?.hash ?? null} onCompare={compare}
              working={Boolean(chats[file] && working.has(chats[file]!))} locked={locked}
              onAsk={ask} onShowChat={() => onShowChat(file)} onError={onError} />
          : <p className="muted pad">Les retouches et les versions de l’asset s’affichent ici.</p>}
      </aside>
    </div>
  );
}
