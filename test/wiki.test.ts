/** Wiki du jeu : socle de docs/wiki et sommaire généré dans AGENTS.md. */
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { describePage, SUMMARY_END, SUMMARY_START, syncAgents, WIKI_SECTIONS, wikiPages } from '../src/core/wiki';
import { newProject, temp } from './helpers';

const write = (dir: string, file: string, content: string) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), content);
};
const agents = (dir: string) => readFileSync(path.join(dir, 'AGENTS.md'), 'utf8');

describe('wiki du projet', () => {
  it('crée le socle sans sommaire tant qu\'aucune page n\'est résumée', async () => {
    const project = await newProject('2d');
    for (const section of WIKI_SECTIONS) {
      expect(readFileSync(path.join(project.dir, 'docs/wiki', section.dir, 'index.md'), 'utf8')).toBe(`# ${section.title}\n`);
    }
    expect(existsSync(path.join(project.dir, 'AGENTS.md'))).toBe(false);
  });

  it('lit titres et résumés, dans les sous-dossiers, sans les liens ni les autres fichiers', async () => {
    const project = await newProject('2d');
    write(project.dir, 'docs/wiki/son/musique/theme.md', '# Thème\n\nUne boucle de 30 s.\n');
    write(project.dir, 'docs/wiki/code/sans-titre.md', 'Texte seul.\n');
    write(project.dir, 'docs/wiki/code/notes.txt', 'ignoré');
    const outside = path.join(temp(), 'dehors.md');
    writeFileSync(outside, '# Dehors\n\nsecret\n');
    symlinkSync(outside, path.join(project.dir, 'docs/wiki/code/lien.md'));

    const pages = wikiPages(project.dir).filter((page) => page.summary);
    expect(pages).toEqual([
      { path: 'docs/wiki/code/sans-titre.md', title: 'sans-titre', summary: 'Texte seul.' },
      { path: 'docs/wiki/son/musique/theme.md', title: 'Thème', summary: 'Une boucle de 30 s.' },
    ]);
    expect(describePage(`# T\n\n${'x'.repeat(300)}`, 't').summary).toHaveLength(120);
  });

  it('ajoute le sommaire, le remplace sans toucher au reste, et ne réécrit pas pour rien', async () => {
    const project = await newProject('2d');
    write(project.dir, 'AGENTS.md', '# Règles\n\nPas de singletons.\n');
    write(project.dir, 'docs/wiki/gameplay/index.md', '# Gameplay\n\nPlateformes en 2D.\n');
    expect(syncAgents(project.dir)).toBe(true);
    expect(agents(project.dir)).toMatch(/^# Règles\n\nPas de singletons\.\n\n## Wiki du projet\n\n<!-- wiki:sommaire -->/);
    expect(agents(project.dir)).toContain('[Gameplay](docs/wiki/gameplay/index.md) : Plateformes en 2D.');

    write(project.dir, 'AGENTS.md', agents(project.dir) + '\nRègle ajoutée après.\n');
    write(project.dir, 'docs/wiki/niveaux/index.md', '# Niveaux\n\nTrois mondes.\n');
    expect(syncAgents(project.dir)).toBe(true);
    const text = agents(project.dir);
    expect(text.split(SUMMARY_START)).toHaveLength(2);
    expect(text).toContain('[Niveaux](docs/wiki/niveaux/index.md) : Trois mondes.');
    expect(text.slice(text.indexOf(SUMMARY_END))).toContain('Règle ajoutée après.');

    const before = statSync(path.join(project.dir, 'AGENTS.md')).mtimeMs;
    expect(syncAgents(project.dir)).toBe(false);
    expect(statSync(path.join(project.dir, 'AGENTS.md')).mtimeMs).toBe(before);
  });

  it('ne touche pas à un AGENTS.md qui sort du projet', async () => {
    const project = await newProject('2d');
    const outside = path.join(temp(), 'AGENTS.md');
    writeFileSync(outside, 'dehors\n');
    symlinkSync(outside, path.join(project.dir, 'AGENTS.md'));
    write(project.dir, 'docs/wiki/gameplay/index.md', '# Gameplay\n\nRésumé.\n');
    expect(syncAgents(project.dir)).toBe(false);
    expect(readFileSync(outside, 'utf8')).toBe('dehors\n');
  });
});
