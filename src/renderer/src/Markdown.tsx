import { memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

// Le HTML brut n'est pas interprété. Les liens s'ouvrent dans le navigateur, et aucune
// image n'est chargée : le texte vient d'un modèle.
const components: Components = {
  a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer" title={href}>{children}</a>,
  img: ({ alt, src }) => <span className="muted">[image : {alt || String(src ?? '')}]</span>,
  table: ({ children }) => <div className="table"><table>{children}</table></div>,
};

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{text}</ReactMarkdown>
    </div>
  );
});
