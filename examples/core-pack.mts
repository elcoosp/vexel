/**
 * M1 example — pack a fixture folder with @vexel/core.
 *
 * The same planFolderPack planner powers the bridge /pack-folder endpoint
 * (Node) and the extension's zero-server FS-Access path (browser); here it
 * runs with an in-memory I/O adapter to show the seam.
 *
 * Run: node examples/core-pack.mts
 */
import { fence, parseFrontmatter, planFolderPack, type PackIo } from '../packages/core/src/index.ts'

const FILES: Record<string, string> = {
  'src/index.ts': 'export function greet(name: string): string {\n  return `hello ${name}`\n}\n',
  'src/util.py': 'def add(a, b):\n    return a + b\n',
  'SKILL.md':
    '---\nname: greeter\ndescription: Shows how skills are parsed\n---\n\n# Greeter\n\nSay hello.\n',
  'notes.log': 'noise that a .gitignore would filter upstream\n',
  'logo.png': '\u0000not really a png\u0000',
}

const io: PackIo = {
  stat: async (rel) => {
    const content = FILES[rel]
    return content === undefined
      ? null
      : { size: new TextEncoder().encode(content).length, isFile: true }
  },
  read: async (rel) => FILES[rel] ?? null,
}

const pack = await planFolderPack(
  Object.keys(FILES),
  { folderName: 'demo-workspace', rootLabel: 'demo-workspace', note: '' },
  io
)

console.log(pack.content)

// The fence helper picks a backtick run that out-runs anything in the content.
const nested = '```text\nthis block contains ``` fences\n```'
console.log('\n--- collision-safe fencing ---')
console.log(fence(nested, 'md'))

// Frontmatter parsing for SKILL.md headers.
const skill = parseFrontmatter(FILES['SKILL.md'] ?? '', 'fallback-name')
console.log('\n--- SKILL.md frontmatter ---')
console.log(JSON.stringify({ name: skill.name, description: skill.description, body: skill.body }))
