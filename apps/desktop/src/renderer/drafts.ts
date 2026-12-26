/** Недописанное сообщение каждого треда: переключение тредов его не теряет. */
export interface Draft {
  text: string;
  files: string[];
}
export const drafts = new Map<string, Draft>();

export const draftOf = (key: string): Draft => drafts.get(key) ?? { text: "", files: [] };
