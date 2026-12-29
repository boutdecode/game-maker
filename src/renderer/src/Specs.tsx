import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChatItem, SpecsPhase, SpecsState } from '../../shared/api';
import { Elapsed, Item } from './Chat';
import { Markdown } from './Markdown';
import { Proposal, Questions } from './Plan';
import { readImages } from './util';
import { useFollowBottom } from './scroll';

const IMAGES = ['image/png', 'image/jpeg', 'image/webp'];
const STOP = 'Stop : rédige les spécifications.';
const LABELS = { approve: 'Créer le projet dans…', approveEdited: 'Créer avec ma version dans…', discard: 'Continuer les questions' };

/** Vignette d'une image du brouillon, qui n'est pas dans un projet ouvert. */
function Reference({ path, onRemove }: { path: string; onRemove?: () => void }) {
  const [source, setSource] = useState<string>();
  const name = path.split('/').pop()!;
  useEffect(() => {
    let stale = false;
    window.gm.specsImage(path).then((data) => !stale && setSource(data), () => {
      // Brouillon refermé entre-temps.
    });
    return () => { stale = true; };
  }, [path]);
  return (
    <li>
      {source && <img src={source} alt={name} title={name} />}
      {onRemove && <button type="button" aria-label={`Retirer ${name}`} onClick={onRemove}>×</button>}
    </li>
  );
}

interface Props {
  specs: SpecsState;
  /** Choisit le dossier et crée le projet avec ces spécifications. */
  onCreate: (specs: string) => Promise<void>;
  onModels: () => void;
  onError: (error: unknown) => void;
}

/** Co-écriture des spécifications d'un jeu : l'agent questionne jusqu'au stop, puis rédige. */
export function Specs({ specs, onCreate, onModels, onError }: Props) {
  const { name, kind, brief, images, items, pending, startedAt } = specs;
  const [text, setText] = useState('');
  /** Une action est en cours : on évite le double envoi. */
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  /** Version retouchée des spécifications : l'agent doit repartir d'elle, pas de la sienne. */
  const edited = useRef<string | null>(null);
  const started = items.length > 0;
  const working = startedAt !== undefined;
  const results = useMemo(() => new Map(items.flatMap((item) => (item.type === 'result' ? [[item.id, item] as const] : []))), [items]);
  const [plan, questions] = [pending?.plan, pending?.questions];

  useEffect(() => { edited.current = null; }, [plan]);
  const history = useFollowBottom<HTMLDivElement>([items.length, plan, questions]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
    }
  };

  const reply = (message: string, phase: SpecsPhase) => run(async () => {
    history.follow();
    const mine = edited.current;
    await window.gm.replySpecs(mine ? `${message}\n\nJ’ai retouché les spécifications, pars de ma version :\n\n${mine}` : message, phase);
    setText('');
  });

  const attach = (files: File[]) => run(async () => {
    for (const { name, data } of await readImages(files)) await window.gm.addSpecsImage(name, data);
  });

  const accepted = (data: DataTransfer) => [...data.files].filter((file) => IMAGES.includes(file.type));

  const close = () => {
    if (started && !window.confirm('Abandonner la co-écriture ? La discussion et les images seront perdues.')) return;
    void run(() => window.gm.closeSpecs());
  };

  /** Ce qui attend une réponse est affiché en carte : inutile de le répéter juste au-dessus. */
  const waiting = working || !pending ? -1 : items.findLastIndex((item) => item.type === (plan ? 'plan' : 'questions'));
  const show = (item: ChatItem, index: number) => (index === waiting ? null : item.type === 'plan'
    ? <details key={index} className="step"><summary>Spécifications proposées</summary><Markdown text={item.plan} /></details>
    : <Item key={index} item={item} results={results} onOpenFile={() => {}} />);

  return (
    <div className="overlay"
      onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        const files = accepted(event.dataTransfer);
        if (files.length) void attach(files);
        else onError(new Error('Image de référence attendue : .png, .jpg ou .webp.'));
      }}
      onPaste={(event) => {
        const files = accepted(event.clipboardData);
        if (!files.length) return;
        event.preventDefault();
        void attach(files);
      }}>
      <div className={`dialog specs${dragging ? ' dragging' : ''}`} role="dialog" aria-label="Co-écriture des spécifications">
        <div className="row spread">
          <h2>Spécifications de {name}</h2>
          <span className="row">
            {started && <span className="muted" title="Coût de la discussion">{working ? '~' : ''}{specs.costUsd.toFixed(2)} $</span>}
            <button type="button" disabled={busy} onClick={close}>Abandonner</button>
          </span>
        </div>

        <div className="history" ref={history.ref} onScroll={history.onScroll}>
          {!started && (
            <>
              <p>L’agent part de votre description, puis vous questionne (genre, direction artistique, règles…) série après série, jusqu’à ce que vous disiez stop. Il rédige alors les spécifications. Le projet n’est créé qu’une fois celles-ci validées.</p>
              <ul className="muted">
                <li>Dimension : {kind.toUpperCase()}</li>
                {brief.genre.trim() && <li>Type de jeu : {brief.genre}</li>}
                {brief.style.trim() && <li>Graphisme : {brief.style}</li>}
                <li>Description : {brief.description}</li>
              </ul>
            </>
          )}
          {items.map(show)}
          {!working && questions && (
            <Questions key={items.length} questions={questions} title="Quelques questions sur votre jeu" submit="Répondre et continuer" disabled={busy}
              onAnswer={(answers) => void reply(answers, 'ask')}
              stop={{ label: 'Stop : rédiger les spécifications', onStop: (answers) => void reply(`${answers}\n\n${STOP}`, 'write') }} />
          )}
          {!working && plan && (
            <Proposal key={items.length} plan={plan} title="Spécifications à valider" labels={LABELS} disabled={busy}
              onChange={(value) => { edited.current = value === plan ? null : value; }}
              onApprove={(value) => void run(() => onCreate(value))}
              onDiscard={() => void reply('Continuons les questions pour affiner.', 'ask')} />
          )}
        </div>

        <div className="references">
          <label className="button">Ajouter des images de référence…
            <input type="file" accept={IMAGES.join()} multiple disabled={busy}
              onChange={(event) => {
                const files = [...event.target.files ?? []];
                event.target.value = '';
                if (files.length) void attach(files);
              }} />
          </label>
          {images.length > 0
            ? <ul>{images.map((path) => <Reference key={path} path={path} onRemove={started ? undefined : () => void run(() => window.gm.removeSpecsImage(path))} />)}</ul>
            : <span className="muted">Ou collez-les, ou glissez-les ici.</span>}
        </div>
        {started && images.length > 0 && <span className="muted">Une image ajoutée part avec votre prochaine réponse.</span>}
        {images.length > 0 && !specs.vision && <p className="warning">Le modèle choisi ne lit pas les images : décrivez-les à l’agent. Elles seront quand même copiées dans le projet.</p>}

        {working && (
          <div className="working">
            <span>L’agent réfléchit…<span className="muted"> · <Elapsed since={startedAt} /></span></span>
            <button type="button" onClick={() => void window.gm.stopSpecs().catch(onError)}>Interrompre</button>
          </div>
        )}
        {started && !working && !questions && (
          <form className="row" onSubmit={(event) => { event.preventDefault(); void reply(text, plan ? 'write' : 'ask'); }}>
            <textarea aria-label="Message à l’agent" rows={2} value={text} onChange={(event) => setText(event.target.value)}
              placeholder={plan ? 'Vos remarques, pour une nouvelle version…' : 'Votre message, pour reprendre les questions…'} />
            <button className={plan ? '' : 'primary'} disabled={busy || !text.trim()}>{plan ? 'Demander une nouvelle version' : 'Envoyer'}</button>
            {!plan && <button type="button" disabled={busy} onClick={() => void reply([text.trim(), STOP].filter(Boolean).join('\n\n'), 'write')}>Stop : rédiger les spécifications</button>}
          </form>
        )}
        <div className="row spread">
          <span className="muted">Modèle : celui du Chef de projet (<button type="button" className="link inline" onClick={onModels}>Réglages › Modèles</button>)</span>
          {!started && <button type="button" className="primary" disabled={busy} onClick={() => void run(() => window.gm.startSpecs())}>Commencer</button>}
        </div>
      </div>
    </div>
  );
}
