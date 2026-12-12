import type { ReactNode } from 'react';

const COMMANDS = new Set([
  'bash',
  'curl',
  'docker',
  'iex',
  'irm',
  'powershell',
  'proofmesh-client',
  'pwsh',
  'sh',
  'sudo',
  'wget',
]);

function tokenClass(value: string, index: number): string {
  if (index === 0 || COMMANDS.has(value.toLowerCase())) return 'tok-command';
  if (/^https?:\/\//i.test(value)) return 'tok-url';
  if (/^-{1,2}[A-Za-z]/.test(value)) return 'tok-flag';
  return 'tok-arg';
}

/**
 * Renders an install command as copyable code with shell/PowerShell token
 * colours. The source text is preserved exactly; CopyButton still copies the
 * original `command` prop rather than the rendered spans.
 */
export function InstallCommand({ command }: { command: string }) {
  const parts = command.split(/(\s+|\|)/).filter(Boolean);
  const nodes: ReactNode[] = [];

  parts.forEach((part, index) => {
    if (/^\s+$/.test(part)) {
      nodes.push(part);
      return;
    }
    if (part === '|') {
      nodes.push(
        <span key={index} className="tok-pipe">
          |
        </span>,
      );
      return;
    }
    nodes.push(
      <span key={index} className={tokenClass(part, index)}>
        {part}
      </span>,
    );
  });

  return <code className="install-command">{nodes}</code>;
}
