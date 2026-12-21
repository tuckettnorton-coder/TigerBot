import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { access, mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));
const removed = ['massban', 'masskick', 'todo'];

test('removed commands and obsolete shared todo interaction modules are absent', async () => {
  for (const file of [
    'src/commands/Moderation/massban.js',
    'src/commands/Moderation/masskick.js',
    'src/commands/Utility/todo.js',
    'src/handlers/todoButtons.js',
    'src/interactions/buttons/todo/todoShared.js',
    'src/interactions/modals/todo/todoShared.js',
  ]) {
    await assert.rejects(access(path.join(project, file)), { code: 'ENOENT' });
  }
  const aliases = await import('../src/config/commands/commandAliases.js');
  assert.equal(Object.hasOwn(aliases.commandAliases, 'todo'), false);
});

test('real command loader ignores stale removed modules and explicitly unregisters their Discord commands', async t => {
  // Run the actual loader against an isolated set of command modules and a fake
  // Discord REST client. No network connection or bot token is required.
  const temp = await mkdtemp(path.join(os.tmpdir(), 'tigerbot-removed-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  async function write(file, source) {
    const full = path.join(temp, file);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, source);
  }
  await write('package.json', '{"type":"module"}');
  await write('node_modules/discord.js/package.json', '{"name":"discord.js","type":"module","exports":"./index.js"}');
  await write('node_modules/discord.js/index.js', 'export class Collection extends Map {}');
  await write('src/utils/logger.js', 'export const logger = { info(){}, warn(){}, error(){}, debug(){} };');
  await write('src/config/bot.js', 'export default { commands: {} };');
  const loader = await readFile(path.join(project, 'src/handlers/loaders/commandLoader.js'), 'utf8');
  await write('src/handlers/loaders/commandLoader.js', loader);
  for (const name of [...removed, 'ban', 'kick', 'schematic', 'render']) {
    const category = ['schematic', 'render'].includes(name) ? 'Tools' : 'Moderation';
    const payload = { name, description: name, options: [] };
    await write('src/commands/' + category + '/' + name + '.js',
      'const data=' + JSON.stringify(payload) + '; export default {data:{...data,toJSON(){return data}},execute(){}};');
  }

  const { loadCommands, registerCommands } = await import(pathToFileURL(path.join(temp, 'src/handlers/loaders/commandLoader.js')).href);
  const stored = [...removed, 'ban', 'kick'].map(name => ({ name, id: name + '-id' }));
  const deletions = [], registrations = [];
  let registered = null;
  const client = {
    guilds: { cache: new Map([['guild', { id: 'guild' }]]) },
    rest: {
      async get() { return registered || stored; },
      async delete(route) { deletions.push(route); },
      async put(route, { body }) {
        registrations.push({ route, body });
        if (route.endsWith('/guilds/guild/commands')) registered = body;
        return body;
      },
    },
  };
  await loadCommands(client);
  for (const name of removed) assert.equal(client.commands.has(name), false);
  for (const name of ['ban', 'kick', 'schematic', 'render']) assert.ok(client.commands.has(name));

  // Even if a stale command somehow appears in memory after loading, the
  // registration path must refuse to publish it.
  const stale = { name: 'todo', description: 'stale', options: [] };
  client.commands.set('todo', { data: { ...stale, toJSON() { return stale; } }, execute() {} });
  await registerCommands(client, { clientId: 'bot' });
  assert.deepEqual(deletions.sort(), removed.map(name => '/applications/bot/guilds/guild/commands/' + name + '-id').sort());
  assert.deepEqual(registered.map(cmd => cmd.name).sort(), ['ban', 'kick', 'render', 'schematic']);
  assert.ok(registrations.some(r => r.route === '/applications/bot/commands' && r.body.length === 0));
});
