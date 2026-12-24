import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

const SAMPLE = [
  'You are currently using your subscription to power your Claude Code usage',
  '',
  'Current session: 24% used · 2h 14m of 5h · resets Dec 23 at 12:10am (America/Chicago)',
  'Current week (all models): 23% used · day 2 of 7 · resets Dec 28 at 8am (America/Chicago)',
  'Current week (Fable): 22% used · resets Dec 28 at 8am (America/Chicago)',
  '',
  "What's contributing to your usage?",
  '  Top skills: /secretskill 7%',
].join('\n')

const ok = (result: string) => ({
  exitCode: 0,
  stdout: JSON.stringify({ result, is_error: false }),
  stderr: '',
})

type Ran = { exitCode: number; stdout: string; stderr: string }
type Call = { argv: readonly string[]; init?: { env?: Record<string, string>; timeoutMs?: number } }

const NOW = Date.UTC(2026, 11, 22, 18)

const configAt = (fetchedAtMs: number) =>
  JSON.stringify({ cachedUsageUtilization: { fetchedAtMs }, other: 'private' })

// The current test's clock. A click only starts the check: a timer runs it.
let timers: { advance: (ms: number) => Promise<void> }

const settle = async () => {
  for (let i = 0; i < 1000; i += 1) await Promise.resolve()
}

/** Lets the check a click started run as far as it can. */
const checked = async () => {
  await timers.advance(0)
  await settle()
}

// Stands for the engine: a clock, an environment and a process runner.
const world = (
  on: On,
  answer: () => Ran | { deny: string } | Promise<Ran>,
  env: Record<string, string> = {},
  config: () => string | null = () => configAt(NOW),
  stored: Record<string, unknown> = {},
  broken?: 'store.get' | 'store.set',
  isInstalled = true,
) => {
  on('fs.exists', () => ({ value: isInstalled }))
  const writes: unknown[] = []

  if (broken === undefined) {
    mock.store(on, stored)
  } else {
    on('store.get', () =>
      broken === 'store.get' ? { deny: 'disk gone' } : { value: undefined },
    )
    on('store.set', (_, e) => {
      writes.push(e)

      return broken === 'store.set' ? { deny: 'disk full' } : { value: undefined }
    })
  }

  const calls: Call[] = []
  const reads: string[] = []
  on('fs.read', (_, e) => {
    reads.push(e.path)
    const text = config()

    return text === null ? { deny: 'no such file' } : { value: text }
  })
  const clock = mock.clock(on, { now: NOW })
  timers = clock
  mock.env(on, { HOME: '/home/someone', ...env })
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>other band</Text>
  })
  on('process.run', async (_, e) => {
    calls.push(e)
    const ran = await answer()

    if ('deny' in ran) {
      return ran
    }

    return {
      value: { ...ran, isStdoutTruncated: false, isStderrTruncated: false },
    }
  })

  return { calls, clock, reads, writes }
}

const mount = (
  $: Engine,
  hasSurvey = false,
  surface: 'terminal' | 'desktop' | 'vscode' | 'mobile' = 'desktop',
) =>
  $.ui.mount({
    plugin: 'weekly-usage',
    surface,
    component: 'AbovePrompt',
    props: { hasSurvey, bodyColumns: 80, view: {} } as never,
  })

const footer = (
  $: Engine,
  surface: 'terminal' | 'desktop' = 'desktop',
) =>
  $.ui.mount({
    plugin: 'weekly-usage',
    surface,
    component: 'SessionMode',
    props: { modes: [] } as never,
  })

type Drawn = Awaited<ReturnType<typeof mount>>

const shown = async (ui: { findAll: Drawn['findAll'] }) =>
  (await ui.findAll({ type: 'Text' })).map(found => found.text).join('\n')

// The panel and the footer together, as a person on the desktop sees them.
const screen = async ($: Engine) => {
  const band = await mount($)
  const foot = await footer($)

  return {
    band,
    foot,
    findAll: band.findAll,
    find: band.find,
    press: async ({ key }: { key: 'toggle' | 'refresh' }) => {
      await (key === 'toggle' ? foot.press({ key }) : band.press({ key }))
      await checked()
    },
    unmount: async () => {
      await band.unmount()
      await foot.unmount()
    },
  }
}

type Ui = Awaited<ReturnType<typeof screen>>

const label = async (ui: Ui, key: 'toggle' | 'refresh') =>
  (await (key === 'toggle' ? ui.foot : ui.band).find({ key }))?.props?.label

// Opening the panel is what fetches the first time.
const open = (ui: Ui) => ui.press({ key: 'toggle' })

test('no process is spawned without a click', async ($, on) => {
  const { calls, clock } = world(on, () => ok(SAMPLE))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await screen($)
  await $.prompt.submit({ text: 'hi' } as never)
  await clock.advance(3_600_000)

  expect(calls.length).toBe(0)
  expect(await label(ui, 'toggle')).toBe('Weekly - --%')
  expect(await ui.find({ key: 'toggle' })).toBeUndefined()
  expect(await ui.find({ key: 'refresh' })).toBeUndefined()
  expect(await shown(ui)).toBe('other band')
  await ui.unmount()
})

test('opening the panel fetches once and draws each limit', async ($, on) => {
  const { calls } = world(on, () => ok(SAMPLE))
  const ui = await screen($)
  await open(ui)
  const text = await shown(ui)

  expect(calls.length).toBe(1)
  expect(calls[0]?.argv).toEqual([
    '/home/someone/.local/bin/claude', '-p', '/usage', '--output-format', 'json',
    '--no-session-persistence', '--safe-mode', '--setting-sources', 'user',
  ])
  expect(calls[0]?.init?.env).toEqual({ WEEKLY_USAGE_CHILD: '1' })
  expect(calls[0]?.init?.timeoutMs).toBe(15_000)
  // Never the session's working folder.
  expect((calls[0]?.init as { cwd?: string })?.cwd).toBe('/home/someone')
  expect(text).toContain('Plan usage limits')
  expect(text).toContain('Data from 12')
  expect(text).toContain('5-hour limit\nResets Wed 12:10 AM\n24%')
  expect(text).toContain('Weekly · all models\nResets Mon 8:00 AM\n23%')
  expect(text).toContain('Weekly · Fable\nResets Mon 8:00 AM\n22%')
  expect(text).not.toContain('America')
  const widths = (await ui.findAll({ type: 'Box' }))
    .map(found => (found.props as { width?: unknown }).width)
    .filter(width => typeof width === 'string' && width !== '100%')
  expect(widths).toEqual(['24%', '23%', '22%'])
  expect(text).not.toContain('secretskill')
  expect(text).not.toContain('contributing')
  expect(text).toContain('other band')
  await ui.unmount()
})

const FAILURES: [string, () => Ran | { deny: string }, RegExp][] = [
  ['cannot start', () => ({ deny: 'spawn ENOENT' }), /Usage check failed at .*: .*spawn ENOENT/],
  ['exits nonzero', () => ({ exitCode: 2, stdout: '', stderr: 'boom' }), /exited with code 2: boom/],
  ['prints no JSON', () => ({ exitCode: 0, stdout: 'not json', stderr: '' }), /could not be read as JSON/],
  ['reports an error', () => ({ exitCode: 0, stdout: '{"is_error":true,"result":"Not logged in"}', stderr: '' }), /reported an error: Not logged in/],
]

for (const [name, fail, wanted] of FAILURES) {
  test(`a run that ${name} shows an error and keeps the older reading`, async ($, on) => {
    let isFailing = false
    world(on, () => (isFailing ? fail() : ok(SAMPLE)))
    const ui = await screen($)
    await open(ui)
    isFailing = true
    await ui.press({ key: 'refresh' })
    const text = await shown(ui)

    expect(text).toMatch(wanted)
    expect(text).toContain('Older reading from 12:00')
    expect(text).toContain('5-hour limit')
    expect(await label(ui, 'refresh')).toBe('Refresh usage')
    await ui.unmount()
  })
}

test('a run that times out says so', async ($, on) => {
  const gate: { fail?: () => void } = {}
  const { clock } = world(on, () => new Promise<Ran>((_, reject) => {
    gate.fail = () => reject(new Error('killed'))
  }))
  const ui = await screen($)
  await open(ui)
  await clock.advance(15_000)
  gate.fail?.()
  await settle()

  expect(await shown(ui)).toContain('timed out after 15 s')
  await ui.unmount()
})

test('unmatched wording shows the raw Current lines', async ($, on) => {
  world(on, () => ok('intro\nCurrent session: almost full\nCurrent week (all models): 9% used\nfooter'))
  const ui = await screen($)
  await open(ui)
  const text = await shown(ui)

  expect(text).toContain('Current session: almost full')
  expect(text).toContain('Weekly · all models\n9%')
  expect(text).not.toContain('footer')
  await ui.unmount()
})

test('output with no Current lines is an error and keeps the older reading', async ($, on) => {
  let result = SAMPLE
  world(on, () => ok(result))
  const ui = await screen($)
  await open(ui)
  result = "Not logged in\n\nWhat's contributing to your usage?\n  secretskill 7%"
  await ui.press({ key: 'refresh' })
  const text = await shown(ui)

  expect(text).toMatch(/Usage check failed at .*logged in/)
  expect(text).toContain('Not logged in')
  expect(text).toContain('Older reading from 12:00')
  expect(text).toContain('5-hour limit')
  expect(text).not.toContain('contributing')
  expect(text).not.toContain('secretskill')
  await ui.unmount()
})

test('a line with words but no reset time is shown as written', async ($, on) => {
  world(on, () => ok('Current session: 24% used · limit reached soon'))
  const ui = await screen($)
  await open(ui)

  expect(await shown(ui)).toContain('Current session: 24% used · limit reached soon')
  await ui.unmount()
})

test('fresh numbers carry the time they were fetched', async ($, on) => {
  const { reads } = world(on, () => ok(SAMPLE), {}, () => configAt(NOW - 60_000))
  const ui = await screen($)
  await open(ui)
  const text = await shown(ui)
  const at = new Date(NOW - 60_000)

  expect(reads).toEqual(['/home/someone/.claude.json'])
  expect(text).toContain(`Data from ${at.getHours() % 12 || 12}:59`)
  expect(text).not.toContain('Older reading')
  expect(text).not.toContain('Could not get new numbers')
  expect(text).not.toContain('private')
  await ui.unmount()
})

test('stale numbers are warned about and labeled older', async ($, on) => {
  world(on, () => ok(SAMPLE), {}, () => configAt(NOW - 121_000))
  const ui = await screen($)
  await open(ui)
  const text = await shown(ui)

  expect(text).toContain('Could not get new numbers')
  expect(text).toContain('Older reading from 11')
  expect(text).not.toContain('Data from')
  await ui.unmount()
})

for (const [name, config] of [
  ['file', null],
  ['key', '{}'],
] as const) {
  test(`a missing ${name} says the age is unknown`, async ($, on) => {
    world(on, () => ok(SAMPLE), {}, () => config)
    const ui = await screen($)
    await open(ui)
    const text = await shown(ui)

    expect(text).toContain('Data age unknown')
    expect(text).toContain('5-hour limit')
    expect(await label(ui, 'toggle')).toBe('Weekly - 23%')
    expect(text).not.toContain('Checked')
    expect(text).not.toContain('Data from')
    await ui.unmount()
  })
}

test('other content is kept in both slots, closed and open', async ($, on) => {
  world(on, () => ok(SAMPLE))
  const ui = await screen($)

  for (const isOpen of [false, true]) {
    if (isOpen) await open(ui)

    // In the band, `engine` is the node next(e) handed back inside this mod's
    // own box. A closed band has no box: what was there passes untouched.
    if (isOpen) {
      expect(await ui.band.find({ type: 'engine' })).toBeDefined()
    }
    expect(await shown(ui.band)).toContain('other band')
    expect(await shown(ui.foot)).toContain('other band')
  }
  await ui.unmount()
})

test('closed, the band above the prompt gets nothing added', async ($, on) => {
  world(on, () => ok(SAMPLE))
  const ui = await screen($)
  const boxes = async () => (await ui.findAll({ type: 'Box' })).length
  const before = await boxes()
  await open(ui)
  await open(ui)

  expect(before).toBe(0)
  expect(await boxes()).toBe(0)
  await ui.unmount()
})

test('a survey hides the panel and leaves the footer control', async ($, on) => {
  const { calls } = world(on, () => ok(SAMPLE))
  const foot = await footer($)
  const band = await mount($, true)
  await foot.press({ key: 'toggle' })
  await checked()

  expect(calls.length).toBe(1)
  expect(await shown(band)).toBe('other band')
  expect((await foot.find({ key: 'toggle' }))?.props?.label).toBe('Weekly - 23%')
  await band.unmount()

  // Once the survey is gone the panel that was opened is there.
  const after = await mount($)
  expect(await shown(after)).toContain('Weekly · all models')
  await after.unmount()
  await foot.unmount()
})

test('session start clears a busy flag left behind', async ($, on) => {
  const waiting: ((ran: Ran) => void)[] = []
  world(on, () => new Promise<Ran>(resolve => waiting.push(resolve)))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const ui = await screen($)
  await open(ui)
  const before = await label(ui, 'refresh')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const after = await label(ui, 'refresh')
  for (const resolve of waiting) resolve(ok(SAMPLE))
  await settle()

  expect(before).toBe('Checking usage…')
  expect(after).toBe('Refresh usage')
  await ui.unmount()
})

test('clicks while a check runs spawn nothing more', async ($, on) => {
  const waiting: ((ran: Ran) => void)[] = []
  const { calls } = world(on, () => new Promise<Ran>(resolve => waiting.push(resolve)))
  const ui = await screen($)
  await open(ui)
  // Refresh, close, open again: none may start a second process.
  for (const key of ['refresh', 'toggle', 'toggle'] as const) {
    await ui.press({ key })
  }
  const spawned = calls.length
  const busy = await shown(ui)
  for (const resolve of waiting) resolve(ok(SAMPLE))
  await settle()

  expect(spawned).toBe(1)
  expect(calls.length).toBe(1)
  expect(busy).toContain('Checking…')
  await ui.unmount()
})

test('inside the child the mod draws nothing of its own', async ($, on) => {
  const { calls } = world(on, () => ok(SAMPLE), { WEEKLY_USAGE_CHILD: '1' })
  const ui = await screen($)

  for (const slot of [ui.band, ui.foot]) {
    expect(await slot.find({ key: 'toggle' })).toBeUndefined()
    expect(await shown(slot)).toContain('other band')
  }
  expect(calls.length).toBe(0)
  await ui.unmount()

  // Where the control lives above the prompt, the child draws none there.
  const vscode = await mount($, false, 'vscode')
  expect(await vscode.find({ key: 'toggle' })).toBeUndefined()
  expect(await shown(vscode)).toContain('other band')
  await vscode.unmount()
})

test('a second click closes the panel without fetching', async ($, on) => {
  const { calls } = world(on, () => ok(SAMPLE))
  const ui = await screen($)
  await open(ui)
  await ui.press({ key: 'toggle' })

  expect(calls.length).toBe(1)
  expect(await shown(ui)).toBe('other band')
  expect(await ui.find({ key: 'refresh' })).toBeUndefined()
  await ui.unmount()
})

test('the refresh control fetches again', async ($, on) => {
  let result = SAMPLE
  const { calls } = world(on, () => ok(result))
  const ui = await screen($)
  await open(ui)
  result = SAMPLE.replace('24% used', '41% used')
  await ui.press({ key: 'refresh' })

  expect(calls.length).toBe(2)
  expect(await shown(ui)).toContain('41%')
  await ui.unmount()
})

test('the footer reads --% before a fetch and the weekly figure after', async ($, on) => {
  world(on, () => ok(SAMPLE))
  const ui = await screen($)
  const before = await label(ui, 'toggle')
  await open(ui)

  expect(before).toBe('Weekly - --%')
  expect(await label(ui, 'toggle')).toBe('Weekly - 23%')
  await ui.unmount()
})

test('a figure another session stored shows without a fetch', async ($, on) => {
  const stored = { weekly: { percent: '50', dataAt: NOW - 86_400_000 } }
  const { calls } = world(on, () => ok(SAMPLE), {}, undefined, stored)
  const ui = await screen($)

  expect(await label(ui, 'toggle')).toBe('Weekly - 50%')
  expect(calls.length).toBe(0)
  await ui.unmount()
})

test('an older fetch does not replace a newer stored figure', async ($, on) => {
  const stored = { weekly: { percent: '50', dataAt: NOW } }
  world(on, () => ok(SAMPLE), {}, () => configAt(NOW - 60_000), stored)
  const ui = await screen($)
  await open(ui)

  expect(await label(ui, 'toggle')).toBe('Weekly - 50%')
  await ui.unmount()
})

test('a reset time that cannot be read is shown unchanged', async ($, on) => {
  world(on, () => ok('Current session: 5% used · resets in about an hour'))
  const ui = await screen($)
  await open(ui)

  expect(await shown(ui)).toContain('Resets in about an hour')
  await ui.unmount()
})

test('the terminal has the footer control and words only', async ($, on) => {
  const { calls } = world(on, () => ok(SAMPLE))
  const band = await mount($, false, 'terminal')
  const foot = await footer($, 'terminal')

  expect(await band.find({ key: 'toggle' })).toBeUndefined()
  await foot.press({ key: 'toggle' })
  await checked()

  expect(calls.length).toBe(1)
  expect(await shown(band)).toContain('Weekly · all models')
  expect((await band.find({ key: 'refresh' }))?.props?.label).toBe('Refresh')
  expect((await band.findAll({ type: 'Svg' })).length).toBe(0)
  await band.unmount()
  await foot.unmount()
})

test('where there is no footer the control stays above the prompt', async ($, on) => {
  const { calls } = world(on, () => ok(SAMPLE))

  for (const [surface, figure] of [
    ['vscode', 'Weekly - --%'],
    ['mobile', 'Weekly - 23%'],
  ] as const) {
    const band = await mount($, false, surface)
    const isShut = (await band.find({ key: 'refresh' })) === undefined

    expect((await band.find({ key: 'toggle' }))?.props?.label).toBe(figure)
    if (isShut) await band.press({ key: 'toggle' })
    await checked()

    expect(await shown(band)).toContain('Weekly · all models')
    expect((await band.find({ key: 'toggle' }))?.props?.label).toBe('Weekly - 23%')
    await band.press({ key: 'toggle' })

    expect(await shown(band)).toBe('other band')
    await band.unmount()
  }
  expect(calls.length).toBe(2)
})

test('a check over an earlier reading shows it as older', async ($, on) => {
  const waiting: ((ran: Ran) => void)[] = []
  let isHeld = false
  world(on, () =>
    isHeld ? new Promise<Ran>(resolve => waiting.push(resolve)) : ok(SAMPLE),
  )
  const ui = await screen($)
  await open(ui)
  await ui.press({ key: 'toggle' })
  isHeld = true
  // Reopening starts the check.
  await open(ui)
  const during = await shown(ui)
  const bars = async () =>
    (await ui.findAll({ type: 'Box' }))
      .map(found => (found.props as { backgroundColor?: string }).backgroundColor)
      .filter(color => color === 'inactive' || color === '#3b82f6')
  const busyBars = await bars()
  const busyLabels = (await ui.findAll({ type: 'Text', text: /limit$|^Weekly/ }))
    .map(found => (found.props as { dimColor?: boolean }).dimColor)
  for (const resolve of waiting) resolve(ok(SAMPLE))
  await settle()

  expect(during).toContain('Checking… · older reading from 12:00 PM')
  expect(busyBars).toEqual(['inactive', 'inactive', 'inactive'])
  expect(busyLabels).toEqual([true, true, true])
  expect(await shown(ui)).not.toContain('Checking')
  expect(await bars()).toEqual(['#3b82f6', '#3b82f6', '#3b82f6'])
  await ui.unmount()
})

test('a store that cannot be written keeps the new numbers', async ($, on) => {
  const { writes } = world(on, () => ok(SAMPLE), {}, undefined, {}, 'store.set')
  const ui = await screen($)
  await open(ui)
  const text = await shown(ui)

  expect(writes.length).toBe(1)
  expect(text).toContain('Data from 12:00 PM')
  expect(text).toContain('Weekly · all models')
  expect(text).not.toContain('failed')
  expect(await label(ui, 'refresh')).toBe('Refresh usage')
  await ui.unmount()
})

test('a store that cannot be read still draws the button', async ($, on) => {
  world(on, () => ok(SAMPLE), {}, undefined, {}, 'store.get')
  const ui = await screen($)

  expect(await label(ui, 'toggle')).toBe('Weekly - --%')
  await open(ui)

  expect(await shown(ui)).toContain('Weekly · all models')
  expect(await label(ui, 'toggle')).toBe('Weekly - --%')
  await ui.unmount()
})

test('a PM reset time is read as PM', async ($, on) => {
  world(on, () => ok('Current session: 5% used · resets Dec 23 at 3:10pm (America/Chicago)'))
  const ui = await screen($)
  await open(ui)

  expect(await shown(ui)).toContain('Resets Wed 3:10 PM')
  await ui.unmount()
})

test('a January reset seen in late December is next year', async ($, on) => {
  world(on, () => ok('Current week (all models): 5% used · resets Jan 1 at 9am (America/Chicago)'))
  const ui = await screen($)
  await open(ui)

  // Jan 1 2027 is a Friday; Jan 1 2026 was a Thursday.
  expect(await shown(ui)).toContain('Resets Fri 9:00 AM')
  await ui.unmount()
})

test('the panel fills before a slow store write, and the footer follows it', async ($, on) => {
  const writes: (() => void)[] = []
  let weekly: unknown
  timers = mock.clock(on, { now: NOW })
  mock.env(on, {})
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>other band</Text>
  })
  on('fs.read', () => ({ value: configAt(NOW) }))
  on('process.run', () => ({
    value: { ...ok(SAMPLE), isStdoutTruncated: false, isStderrTruncated: false },
  }))
  on('store.get', () => ({ value: weekly }))
  on('store.set', async (_, e) => {
    await new Promise<void>(resolve => writes.push(resolve))
    weekly = e.value

    return { value: undefined }
  })
  const ui = await screen($)
  await open(ui)
  const during = await shown(ui)
  for (const resolve of writes) resolve()
  await settle()

  expect(during).toContain('Weekly · all models')
  expect(during).not.toContain('Checking')
  expect(await label(ui, 'toggle')).toBe('Weekly - 23%')
  await ui.unmount()
})

test('without the installer path, claude is found on PATH', async ($, on) => {
  const { calls } = world(on, () => ok(SAMPLE), {}, undefined, {}, undefined, false)
  const ui = await screen($)
  await open(ui)

  expect(calls[0]?.argv[0]).toBe('claude')
})

test('a moved config folder is read from there', async ($, on) => {
  const { reads } = world(on, () => ok(SAMPLE), { CLAUDE_CONFIG_DIR: '/cfg' })
  const ui = await screen($)
  await open(ui)

  expect(reads).toEqual(['/cfg/.claude.json'])
})

test('a click is answered while a slow check still runs', async ($, on) => {
  const waiting: ((ran: Ran) => void)[] = []
  const { clock } = world(on, () => new Promise<Ran>(resolve => waiting.push(resolve)))
  const band = await mount($)
  const foot = await footer($)
  let answered = 0
  const click = async (press: Promise<unknown>) => {
    void press.then(() => (answered += 1))
    await checked()
  }

  await click(foot.press({ key: 'toggle' }))
  expect(waiting.length).toBe(1)
  expect(answered).toBe(1)
  expect(await shown(band)).toContain('Checking…')

  // Past the 10 seconds a click may take, the numbers still arrive.
  await clock.advance(12_000)
  waiting[0]?.(ok(SAMPLE))
  await settle()
  expect(await shown(band)).toContain('Weekly · all models')
  expect((await foot.find({ key: 'toggle' }))?.props?.label).toBe('Weekly - 23%')

  await click(band.press({ key: 'refresh' }))
  expect(waiting.length).toBe(2)
  expect(answered).toBe(2)
  waiting[1]?.(ok(SAMPLE.replace('23% used', '31% used')))
  await settle()
  expect((await foot.find({ key: 'toggle' }))?.props?.label).toBe('Weekly - 31%')
  await band.unmount()
  await foot.unmount()
})
