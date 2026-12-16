// UI-side command handling. Subscribes at module load so commands sent right after the page
// loads are never lost; handlers registered later receive anything that arrived first.
import type { CommandArgs, CommandId } from '../shared/commands';

type Handler = (args: unknown) => void;
const handlers = new Map<string, Handler>();
const early: { id: string; args: unknown }[] = [];

window.nusic.on('commands.run', ({ id, args }) => {
  const h = handlers.get(id);
  if (h) h(args);
  else early.push({ id, args });
});

export function onUiCommand<Id extends CommandId>(
  id: Id,
  handler: (args: CommandArgs<Id>) => void,
): () => void {
  handlers.set(id, handler as Handler);
  for (let i = early.length - 1; i >= 0; i--) {
    const c = early[i];
    if (c?.id === id) {
      early.splice(i, 1);
      handler(c.args as CommandArgs<Id>);
    }
  }
  return () => {
    if (handlers.get(id) === handler) handlers.delete(id);
  };
}

export function runCommand<Id extends CommandId>(
  id: Id,
  args: CommandArgs<Id>,
  origin: 'palette' | 'keybinding' | 'menu' = 'menu',
): void {
  void window.nusic.commands.dispatch({ id, args, origin });
}
