import { useState } from 'react';
import type { Question } from '../../shared/api';
import { Markdown } from './Markdown';

interface QuestionsProps {
  questions: Question[];
  onAnswer: (text: string) => void;
}

export function Questions({ questions, onAnswer }: QuestionsProps) {
  const [chosen, setChosen] = useState<string[]>([]);
  const [free, setFree] = useState<string[]>([]);
  const answer = (index: number) => free[index]?.trim() || chosen[index];
  const set = (list: string[], index: number, value: string) => Object.assign([...list], { [index]: value });

  const submit = () => onAnswer(questions.map((q, i) => `${q.question}\n→ ${answer(i) ?? 'à toi de choisir'}`).join('\n\n'));

  return (
    <form className="card-plan" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <strong>Avant de proposer un plan</strong>
      {questions.map((q, index) => (
        <fieldset key={index}>
          <legend>{q.question}</legend>
          {q.options.map((option) => (
            <label key={option} className="choice">
              <input type="radio" name={`q${index}`} checked={chosen[index] === option && !free[index]}
                onChange={() => { setChosen(set(chosen, index, option)); setFree(set(free, index, '')); }} />
              {option}
            </label>
          ))}
          <input aria-label={`Autre réponse : ${q.question}`} placeholder={q.options.length ? 'Autre…' : 'Votre réponse'}
            value={free[index] ?? ''} onChange={(e) => setFree(set(free, index, e.target.value))} />
        </fieldset>
      ))}
      <button className="primary">Envoyer les réponses</button>
    </form>
  );
}

interface ProposalProps {
  plan: string;
  onApprove: (plan: string) => void;
  onDiscard: () => void;
  /** Libellés quand valider ne lance pas le travail. */
  labels?: { approve: string; approveEdited: string; discard: string };
}

const LAUNCH = { approve: 'Valider et lancer', approveEdited: 'Valider ma version et lancer', discard: 'Abandonner' };

export function Proposal({ plan, onApprove, onDiscard, labels = LAUNCH }: ProposalProps) {
  const [text, setText] = useState(plan);
  const [editing, setEditing] = useState(false);
  return (
    <div className="card-plan">
      <div className="row spread">
        <strong>Plan à valider</strong>
        <button onClick={() => setEditing(!editing)}>{editing ? 'Voir la mise en forme' : 'Modifier le texte'}</button>
      </div>
      {editing
        ? <textarea aria-label="Plan proposé" rows={18} value={text} onChange={(e) => setText(e.target.value)} />
        : <Markdown text={text} />}
      <span className="muted">Modifiez le texte, ou écrivez vos remarques plus bas pour une nouvelle version.</span>
      <div className="row end">
        <button onClick={onDiscard}>{labels.discard}</button>
        <button className="primary" disabled={!text.trim()} onClick={() => onApprove(text)}>
          {text === plan ? labels.approve : labels.approveEdited}
        </button>
      </div>
    </div>
  );
}
