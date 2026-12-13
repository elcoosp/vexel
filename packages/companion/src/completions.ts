/**
 * M73 — shell completions for `vexel-companion`, emitted from the static
 * command/flag table (the same vocabulary the CLI answers). Output is a
 * deterministic script per shell; the snapshot test pins it.
 */
export const CLI_COMMANDS = [
  'daemon',
  'host',
  'status',
  'stop',
  'install',
  'repair',
  'uninstall',
  'registration-status',
  'doctor',
  'logs',
  'workspaces',
  'permissions',
  'skills',
  'migrate-from-bridge',
  'version',
  'completions',
] as const

export const CLI_FLAGS = [
  '--json',
  '--socket',
  '--state-dir',
  '--root',
  '--lines',
  '--filter',
  '--kind',
  '--shell',
  '--binary',
  '--apply',
  '--config-dir',
  '--bridge-state-dir',
  '--skills-dir',
] as const

export type CompletionShell = 'bash' | 'zsh' | 'fish'

export function emitCompletions(shell: CompletionShell): string {
  const cmds = CLI_COMMANDS.join(' ')
  const flags = CLI_FLAGS.join(' ')
  if (shell === 'bash') {
    return [
      '# vexel-companion bash completions (M73)',
      '_vexel_companion() {',
      '  local cur="${COMP_WORDS[COMP_CWORD]}"',
      '  if [[ "$cur" == --* ]]; then',
      '    COMPREPLY=( $(compgen -W "' + flags + '" -- "$cur") )',
      '  else',
      '    COMPREPLY=( $(compgen -W "' + cmds + '" -- "$cur") )',
      '  fi',
      '}',
      'complete -F _vexel_companion vexel-companion',
      '',
    ].join('\n')
  }
  if (shell === 'zsh') {
    return [
      '#compdef vexel-companion',
      '# vexel-companion zsh completions (M73)',
      '_vexel_companion() {',
      '  _arguments \\',
      "    '1:command:(" + cmds + ")' \\",
      "    '*:flag:(" + flags + ")'",
      '}',
      '_vexel_companion "$@"',
      '',
    ].join('\n')
  }
  return [
    '# vexel-companion fish completions (M73)',
    ...CLI_COMMANDS.map(
      (c) => 'complete -c vexel-companion -n "__fish_use_subcommand" -a "' + c + '"'
    ),
    ...CLI_FLAGS.map((f) => 'complete -c vexel-companion -l "' + f.slice(2) + '"  # ' + f),
    '',
  ].join('\n')
}
