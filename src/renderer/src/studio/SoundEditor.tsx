import { useEffect, useRef, useState } from 'react';
import { assetUrl } from '../util';
import { cut, encodeWav, wavRate, fade, gain, length, normalize, peak, toBase64, trim, waveform, type Sound, type Span } from './audio';

const MAX_HISTORY = 30;

interface Props {
  file: string;
  locked: boolean;
  onDirty: (dirty: boolean) => void;
  onSaved: () => void;
  onError: (error: unknown) => void;
}

/** Décode à la fréquence du fichier : enregistrer ne doit pas la changer. */
async function decode(file: string): Promise<Sound> {
  const response = await fetch(`${assetUrl('project', file)}?v=${Date.now()}`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`Lecture de ${file} impossible.`);
  const bytes = await response.arrayBuffer();
  const rate = wavRate(bytes);
  const context = new OfflineAudioContext(1, 1, rate && rate >= 3000 && rate <= 768_000 ? rate : 44_100);
  const buffer = await context.decodeAudioData(bytes);
  return { sampleRate: buffer.sampleRate, channels: Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index).slice()) };
}

const seconds = (sound: Sound, samples: number) => `${(samples / sound.sampleRate).toFixed(2)} s`;

/** Éditeur d'un WAV du projet : sélection sur la forme d'onde, rognage, fondus, gain, normalisation. */
export function SoundEditor({ file, locked, onDirty, onSaved, onError }: Props) {
  const [sound, setSound] = useState<Sound | null>(null);
  const [undo, setUndo] = useState<Sound[]>([]);
  const [selection, setSelection] = useState<Span | null>(null);
  const [decibels, setDecibels] = useState(3);
  const [saving, setSaving] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const dragging = useRef<number | null>(null);
  const player = useRef<{ context: AudioContext; source: AudioBufferSourceNode } | null>(null);
  const dirty = undo.length > 0;

  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  useEffect(() => () => { onDirty(false); void player.current?.context.close(); }, [onDirty]);

  useEffect(() => {
    let stale = false;
    decode(file).then((decoded) => {
      if (stale) return;
      setSound(decoded);
      setUndo([]);
      setSelection(null);
    }).catch(onError);
    return () => { stale = true; };
  }, [file, onError]);

  // Forme d'onde et sélection.
  useEffect(() => {
    const target = canvas.current;
    if (!target || !sound) return;
    const width = target.clientWidth || 800;
    const height = target.clientHeight || 200;
    target.width = width;
    target.height = height;
    const context = target.getContext('2d')!;
    context.clearRect(0, 0, width, height);
    const total = length(sound);
    if (selection && total) {
      context.fillStyle = 'rgba(91,140,255,0.25)';
      context.fillRect((selection[0] / total) * width, 0, ((selection[1] - selection[0]) / total) * width, height);
    }
    context.strokeStyle = '#5fc48a';
    context.beginPath();
    waveform(sound, width).forEach(([min, max], x) => {
      context.moveTo(x + 0.5, ((1 - max) / 2) * height);
      context.lineTo(x + 0.5, ((1 - min) / 2) * height + 1);
    });
    context.stroke();
    context.strokeStyle = 'rgba(255,255,255,0.15)';
    context.beginPath();
    context.moveTo(0, height / 2);
    context.lineTo(width, height / 2);
    context.stroke();
  }, [sound, selection]);

  if (!sound) return <p className="muted pad">Chargement…</p>;
  const total = length(sound);
  const span: Span = selection && selection[1] > selection[0] ? selection : [0, total];

  const sampleAt = (event: React.PointerEvent) => {
    const rect = canvas.current!.getBoundingClientRect();
    return Math.round(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * total);
  };

  const change = (operation: (current: Sound) => Sound, keepSelection = true) => {
    setUndo((stack) => [...stack.slice(-MAX_HISTORY + 1), sound]);
    setSound(operation(sound));
    if (!keepSelection) setSelection(null);
  };

  const stop = () => {
    try { player.current?.source.stop(); } catch { /* déjà fini */ }
  };

  const play = () => {
    stop();
    const context = player.current?.context ?? new AudioContext();
    const buffer = context.createBuffer(sound.channels.length, Math.max(1, total), sound.sampleRate);
    sound.channels.forEach((channel, index) => buffer.copyToChannel(new Float32Array(channel), index));
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.start(0, span[0] / sound.sampleRate, (span[1] - span[0]) / sound.sampleRate);
    player.current = { context, source };
  };

  const save = async () => {
    setSaving(true);
    try {
      await window.gm.writeAsset(file, toBase64(encodeWav(sound)));
      setUndo([]);
      onSaved();
    } catch (error) {
      onError(error);
    } finally {
      setSaving(false);
    }
  };

  const selected = selection !== null && selection[1] > selection[0];

  return (
    <div className="sound-editor">
      <div className="bar editor-tools">
        <span className="row">
          <button onClick={play} title="Lit la sélection, ou tout le son">▶ Écouter</button>
          <button onClick={stop}>■</button>
          <span className="muted">{selected ? `${seconds(sound, span[0])} → ${seconds(sound, span[1])}` : `${seconds(sound, total)} · ${sound.channels.length === 1 ? 'mono' : 'stéréo'} · ${sound.sampleRate} Hz`}</span>
        </span>
        <span className="row">
          <button disabled={!undo.length} title="Annuler" onClick={() => { setSound(undo[undo.length - 1]!); setUndo(undo.slice(0, -1)); setSelection(null); }}>↶</button>
          <button className="primary" disabled={!dirty || saving || locked} title={locked ? 'Un agent travaille' : undefined} onClick={() => void save()}>{saving ? 'Enregistrement…' : 'Enregistrer'}</button>
        </span>
      </div>
      <canvas ref={canvas} className="waveform" aria-label="Forme d’onde"
        onPointerDown={(event) => { dragging.current = sampleAt(event); setSelection([dragging.current, dragging.current]); canvas.current!.setPointerCapture(event.pointerId); }}
        onPointerMove={(event) => { if (dragging.current === null) return; const at = sampleAt(event); setSelection([Math.min(dragging.current, at), Math.max(dragging.current, at)]); }}
        onPointerUp={() => { dragging.current = null; }} />
      <div className="row wrap editor-actions">
        <button disabled={!selected} onClick={() => change((current) => trim(current, span), false)}>Rogner à la sélection</button>
        <button disabled={!selected} onClick={() => change((current) => cut(current, span), false)}>Supprimer la sélection</button>
        <button disabled={!selected} onClick={() => change((current) => fade(current, span, 'in'))}>Fondu d’entrée</button>
        <button disabled={!selected} onClick={() => change((current) => fade(current, span, 'out'))}>Fondu de sortie</button>
        <label className="inline">Gain
          <input type="number" step={1} min={-24} max={24} value={decibels} onChange={(e) => setDecibels(Number(e.target.value))} /> dB
        </label>
        <button onClick={() => change((current) => gain(current, span, decibels))}>Appliquer</button>
        <button title="Amène le pic à -0,2 dB" onClick={() => change((current) => normalize(current, span))}>Normaliser</button>
        <span className="muted">Pic : {(20 * Math.log10(peak(sound, span) || 1e-6)).toFixed(1)} dB{selected ? ' (sélection)' : ''}</span>
      </div>
    </div>
  );
}
