import { useEffect, useRef, useState } from 'react';
import { Ask, type OnAsk } from './Ask';
import { languageOf, monaco } from './monaco';
import { SceneView } from './SceneView';

interface Props {
  file: string;
  /** Change quand les fichiers du projet changent sur le disque. */
  version: number;
  onDirty: (dirty: boolean) => void;
  /** Un agent travaille déjà. */
  busy: boolean;
  onAsk: OnAsk;
  onError: (error: unknown) => void;
}

export function Editor({ file, version, onDirty, busy, onAsk, onError }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const saved = useRef('');
  const [dirty, setDirty] = useState(false);
  /** Texte montré par l'aperçu de scène ; `null` tant qu'on édite. */
  const [preview, setPreview] = useState<string | null>(null);

  const mark = (value: boolean) => { setDirty(value); onDirty(value); };

  const save = async () => {
    const content = editor.current!.getValue();
    await window.gm.writeFile(file, content);
    saved.current = content;
    mark(false);
  };
  const trySave = () => void save().catch(onError);
  const saveRef = useRef(trySave);
  saveRef.current = trySave;

  /** L'agent lit le disque : on enregistre d'abord ce qui ne l'est pas. */
  const ask: OnAsk = async (role, request) => {
    if (dirty) await save();
    await onAsk(role, request);
  };

  /** Godot lit le disque : on enregistre d'abord ce qui ne l'est pas. */
  const openInGodot = async () => {
    if (dirty) await save();
    await window.gm.openGodot(file);
  };

  useEffect(() => {
    const instance = monaco.editor.create(host.current!, {
      theme: 'vs-dark', automaticLayout: true, minimap: { enabled: false }, language: languageOf(file), value: '',
      insertSpaces: !file.endsWith('.gd'),
    });
    editor.current = instance;
    instance.onDidChangeModelContent(() => {
      mark(instance.getValue() !== saved.current);
      setPreview((shown) => (shown === null ? null : instance.getValue()));
    });
    instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveRef.current());
    return () => {
      instance.getModel()?.dispose();
      instance.dispose();
    };
  }, [file]);

  // Recharge depuis le disque, sans écraser des modifications non enregistrées.
  useEffect(() => {
    let stale = false;
    window.gm.readFile(file).then((content) => {
      const instance = editor.current;
      if (stale || !instance || instance.getValue() !== saved.current || content === saved.current) return;
      saved.current = content;
      instance.setValue(content);
    }).catch(onError);
    return () => { stale = true; };
  }, [file, version, onError]);

  return (
    <div className="editor">
      <div className="bar">
        <code>{file}{dirty ? ' •' : ''}</code>
        <span className="row">
          {file.endsWith('.tscn') && (
            <>
              <button onClick={() => setPreview(preview === null ? editor.current!.getValue() : null)}>
                {preview === null ? 'Aperçu' : 'Éditeur'}
              </button>
              <button title="L’éditeur exécute les scripts du projet avec vos droits" onClick={() => void openInGodot().catch(onError)}>
                Ouvrir la scène dans Godot
              </button>
            </>
          )}
          <button disabled={!dirty} onClick={trySave}>Enregistrer</button>
        </span>
      </div>
      {/* L'éditeur reste monté sous l'aperçu pour garder les modifications. */}
      <div ref={host} className="code" hidden={preview !== null} />
      {preview !== null && <SceneView file={file} source={preview} version={version} />}
      <Ask file={file} busy={busy} onAsk={ask} onError={onError} />
    </div>
  );
}
