/**
 * Fait cohabiter les demandes menées en parallèle dans le même dossier : qui peut démarrer,
 * qui écrit quoi, et ce que chacune commite.
 */

/** Documents que toute l'équipe complète : les réserver bloquerait tout le monde. */
const SHARED = ['docs/TASKS.md', 'docs/BUGS.md', 'docs/ASSETS.md'];

export interface Job {
  chat: string;
  /** Nom de l'onglet, cité dans les refus. */
  name: string;
  /** Faux en mode plan, qui ne modifie rien. */
  writes: boolean;
  /** Exécution d'un plan validé qui refuse d'en croiser un autre (réglage « Attendre la fin des demandes »). */
  plan?: boolean;
  /** Le plan change de branche : personne d'autre ne doit écrire. */
  exclusive?: boolean;
}

interface Entry extends Job {
  files: Set<string>;
  /** Le travail sur les fichiers a commencé. */
  started: boolean;
  /** Une autre demande a écrit pendant celle-ci. */
  overlapped: boolean;
}

export interface Ticket {
  /**
   * À appeler juste avant de toucher aux fichiers. `first` : personne d'autre n'écrit ;
   * `label` : les demandes qui se chevauchent depuis, pour leur point de sauvegarde commun.
   */
  start(label: string): { first: boolean; label: string };
  /** Réserve un fichier du projet jusqu'à la fin ; rend la raison d'un refus. */
  claim(file: string): string | null;
  /** Ce que la demande a écrit, et s'il faut s'en tenir là au moment de commiter. */
  written(): { files: string[]; others: boolean; overlapped: boolean };
  release(): void;
}

export class Coordinator {
  private readonly active = new Map<string, Entry>();
  private labels: string[] = [];

  join(job: Job): Ticket {
    const writers = [...this.active.values()].filter((entry) => entry.writes);
    if (this.active.has(job.chat)) throw new Error('Un agent travaille déjà dans cet onglet.');
    if (job.writes) {
      const alone = writers.find((entry) => entry.exclusive);
      if (alone) throw new Error(`Un plan se développe sur sa branche (onglet « ${alone.name} ») : attendez sa fin.`);
      if (job.exclusive && writers.length) throw new Error('Un plan sur sa propre branche s’exécute seul : attendez la fin des autres onglets.');
      const plan = job.plan && writers.find((entry) => entry.plan);
      if (plan) throw new Error(`Un plan est déjà en cours d’exécution (onglet « ${plan.name} ») : attendez sa fin.`);
    }
    const entry: Entry = { ...job, files: new Set(), started: false, overlapped: false };
    this.active.set(job.chat, entry);

    const others = () => [...this.active.values()].filter((other) => other !== entry && other.writes && other.started);
    return {
      start: (label) => {
        const running = others();
        if (!running.length) this.labels = [];
        else for (const other of [...running, entry]) other.overlapped = true;
        entry.started = true;
        this.labels.push(label);
        return { first: !running.length, label: this.labels.join(' + ') };
      },
      claim: (file) => {
        if (!SHARED.includes(file)) {
          const owner = [...this.active.values()].find((other) => other !== entry && other.files.has(file));
          if (owner) {
            return `${file} est réservé par l’onglet « ${owner.name} » jusqu’à la fin de sa demande. `
              + 'Ne contourne pas ce refus (ni copie, ni autre fichier à sa place) : continue sans, et signale-le à l’utilisateur.';
          }
        }
        entry.files.add(file);
        return null;
      },
      written: () => ({ files: [...entry.files], others: others().length > 0, overlapped: entry.overlapped }),
      release: () => {
        if (this.active.get(job.chat) === entry) this.active.delete(job.chat);
      },
    };
  }
}
