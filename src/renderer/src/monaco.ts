import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker?worker';

self.MonacoEnvironment = { getWorker: (_, label) => (label === 'json' ? new JsonWorker() : new EditorWorker()) };

// Coloration GDScript minimale : Monaco n'en fournit pas.
monaco.languages.register({ id: 'gdscript' });
monaco.languages.setMonarchTokensProvider('gdscript', {
  keywords: ['and', 'as', 'assert', 'await', 'break', 'class', 'class_name', 'const', 'continue', 'elif', 'else', 'enum',
    'extends', 'false', 'for', 'func', 'if', 'in', 'is', 'match', 'not', 'null', 'or', 'pass', 'return', 'self', 'signal',
    'static', 'super', 'true', 'var', 'void', 'while', 'yield'],
  tokenizer: {
    root: [
      [/#.*$/, 'comment'],
      [/@\w+/, 'annotation'],
      [/[A-Z]\w*/, 'type'],
      [/[a-zA-Z_]\w*/, { cases: { '@keywords': 'keyword', '@default': 'identifier' } }],
      [/\d+(\.\d+)?/, 'number'],
      [/"([^"\\]|\\.)*"/, 'string'],
      [/'([^'\\]|\\.)*'/, 'string'],
    ],
  },
});

export function languageOf(file: string): string {
  const extension = file.split('.').pop()?.toLowerCase();
  return { gd: 'gdscript', py: 'python', json: 'json', md: 'markdown', godot: 'ini', tscn: 'ini', tres: 'ini', cfg: 'ini' }[extension ?? ''] ?? 'plaintext';
}

export { monaco };
