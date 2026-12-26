// Which of the command dialogs is open (CommandDialogs.tsx renders them).
import { create } from 'zustand';

export interface FormRequest {
  commandId: string;
  /** Opened from the shortcut list to make an own command: saving goes back there. */
  fromKeymap?: boolean;
  /** The own command whose title and values the form changes. */
  editId?: string;
}

export const useCommandDialogs = create<{ form: FormRequest | null; result: { title: string; value: unknown } | null }>(() => ({ form: null, result: null }));

export const openForm = (request: FormRequest) => useCommandDialogs.setState({ form: request });
export const openResult = (title: string, value: unknown) => useCommandDialogs.setState({ result: { title, value } });
