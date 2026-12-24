import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { UsageView, WeeklyMark } from '../types'
import {
  REFRESH_SVG,
  limitName,
  resetText,
  timeText,
  weeklyOf,
  whole,
} from './format'
import { parseUsage } from './parse'

const TIMEOUT_MS = 15_000
// Read for one number only: when the usage figures were last fetched.
const STALE_MS = 120_000
const EMPTY: UsageView = { isBusy: false, reading: null, error: null }

const view = atom({ plugin: 'weekly-usage', key: 'view' } as const, EMPTY)
// Open or closed belongs to this session; the weekly figure to all of them.
const isOpen = atom({ plugin: 'weekly-usage', key: 'isOpen' } as const, false)
const WEEKLY = 'weekly'

const short = (text: string): string =>
  (text.trim().split('\n')[0] ?? '').slice(0, 200)

const fetchedAt = (config: string): number | null => {
  try {
    const at: unknown = JSON.parse(config)?.cachedUsageUtilization?.fetchedAtMs

    return typeof at === 'number' && at > 0 ? at : null
  } catch {
    return null
  }
}

// The output of one run, parsed, or a thrown Error saying what is wrong.
const readingFrom = (
  exitCode: number,
  stdout: string,
  stderr: string,
) => {
  let reply: { result?: unknown; is_error?: unknown } | null = null

  try {
    reply = JSON.parse(stdout)
  } catch {
    reply = null
  }

  const result = typeof reply?.result === 'string' ? reply.result : null

  if (exitCode !== 0) {
    throw new Error(
      `claude exited with code ${exitCode}: ${short(stderr || result || '')}`,
    )
  }

  if (result === null) {
    throw new Error('claude returned output that could not be read as JSON')
  }

  if (reply?.is_error === true) {
    throw new Error(`claude reported an error: ${short(result)}`)
  }

  if (result.trim() === '') {
    throw new Error('claude returned an empty result')
  }

  return parseUsage(result)
}

// Set before the first await, so two clicks cannot both get past it.
let isRunning = false

const check = async ($: EngineInterface) => {
  try {
    const startedAt = await $.clock.now()

    try {
      const home =
            (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE')) ?? ''
      const installed = `${home}/.local/bin/claude`
      // The native installer's path first: a desktop app's PATH may lack it.
      const program =
        home !== '' && (await $.fs.exists(installed)) ? installed : 'claude'
      // --safe-mode: the child loads no plugins, mods, hooks or custom commands.
      const ran = await $.process.run(
        [
          program,
          '-p',
          '/usage',
          '--output-format',
          'json',
          '--no-session-persistence',
          '--safe-mode',
          // A project's own settings can name a command to run (apiKeyHelper).
          '--setting-sources',
          'user',
        ],
        {
          env: { WEEKLY_USAGE_CHILD: '1' },
          // Away from whatever folder the session is working in.
          ...(home !== '' && { cwd: home }),
          stdin: '',
          timeoutMs: TIMEOUT_MS,
        },
      )
      const parsed = readingFrom(ran.exitCode, ran.stdout, ran.stderr)
      const at = await $.clock.now()

      if (!parsed.isUsage) {
        await update($, view, old => ({
          ...old,
          isBusy: false,
          error: {
            at,
            message:
              'no usage numbers in the output. Check that you are logged in (run claude, then /login)',
            raw: parsed.raw,
          },
        }))
      } else {
        let dataAt: number | null = null

        try {
          const dir =
                (await $.env.get('CLAUDE_CONFIG_DIR')) ??
                (await $.env.get('HOME')) ??
                ''
              dataAt = fetchedAt(await $.fs.read(`${dir}/.claude.json`))
        } catch {
          dataAt = null
        }

        const isStale = dataAt !== null && at - dataAt > STALE_MS
        await update($, view, () => ({
          isBusy: false,
          reading: {
            rows: parsed.rows,
            raw: parsed.raw,
            dataAt,
            isStale,
          },
          error: null,
        }))

        // The panel has its numbers already: the shared figure is extra,
        // and failing to keep it loses nothing.
        const weekly = weeklyOf(parsed.rows)

        if (weekly !== undefined) {
          try {
            const kept = (await $.store.get(WEEKLY)) as
              | WeeklyMark
              | undefined

            // Another session may already hold a newer figure.
            if (dataAt === null || (kept?.dataAt ?? 0) <= dataAt) {
              await $.store.set(WEEKLY, { percent: weekly.percent, dataAt })
              // The store redraws nothing by itself.
              await $.ui.invalidate('ui.render')
            }
          } catch {
            $.ui.log('weekly-usage: the weekly figure was not kept', {
              to: 'debug',
            })
          }
        }
      }
    } catch (thrown) {
      const at = await $.clock.now()
      const detail = short(
        thrown instanceof Error ? thrown.message : String(thrown),
      )
      const message =
        at - startedAt >= TIMEOUT_MS
          ? `timed out after ${TIMEOUT_MS / 1000} s`
          : detail
      await update($, view, old => ({
        ...old,
        isBusy: false,
        error: { at, message },
      }))
    }
  } finally {
    isRunning = false
  }
}

// A click must be answered within 10 seconds or Claude Code cancels it and
// whatever it waits on. The check can take longer, so a timer runs it.
const refresh = async ($: EngineInterface) => {
  if (isRunning) {
    return
  }

  isRunning = true

  try {
    await update($, view, old => ({ ...old, isBusy: true }))
    $.clock.after(0, () => {
      check($).catch(() => {
        $.ui.log('weekly-usage: the usage check could not be shown', { to: 'debug' })
      })
    })
  } catch (thrown) {
    isRunning = false
    throw thrown
  }
}

// The weekly figure as the control's text. No figure yet is not 0%.
const weeklyLabel = async ($: EngineInterface): Promise<string> => {
  let mark: WeeklyMark | undefined

  try {
    mark = (await $.store.get(WEEKLY)) as WeeklyMark | undefined
  } catch {
    mark = undefined
  }

  return `Weekly - ${mark === undefined ? '--' : whole(mark.percent)}%`
}

// Closing only hides the panel; opening is what asks for new numbers.
const toggle = async ($: EngineInterface) => {
  if (await update($, isOpen, value => !value)) {
    await refresh($)
  }
}

export const register: Register = on => {
  // A reload in the middle of a check would otherwise leave "Checking" behind.
  on('session.start', async ($, e, next) => {
    if ((await $.env.get('WEEKLY_USAGE_CHILD')) === undefined) {
      await update($, view, old => ({ ...old, isBusy: false }))
    }

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const isChild = (await $.env.get('WEEKLY_USAGE_CHILD')) !== undefined

    if (isChild || e.props.hasSurvey) {
      return next(e)
    }

    const { isBusy, reading, error } = await read($, view)
    const open = await read($, isOpen)
    // The desktop and terminal have a footer for the control; VS Code and the
    // mobile apps do not, so there it stays above the prompt.
    const hasFooter = e.surface === 'desktop' || e.surface === 'terminal'

    // Closed, add nothing: not even an empty box.
    if (!open && hasFooter) {
      return next(e)
    }

    const now = await $.clock.now()
    const { Box, Button, Text } = $.ui.resolve(e)

    const isStale = reading?.isStale === true
    // What is on screen while a check runs is from an earlier one.
    const isOld = isBusy || isStale || error !== null
    const age =
      reading === null
        ? ''
        : reading.dataAt === null
          ? `${isOld ? 'Older reading, data' : 'Data'} age unknown`
          : `${isOld ? 'Older reading from' : 'Data from'} ${timeText(reading.dataAt, now)}`
    const older = age.replace(/^Older/, 'older')
    const status = !isBusy
      ? age
      : reading === null
        ? 'Checking…'
        : `Checking… · ${older}`
    // The terminal draws no Svg: its controls are words.
    const Svg = e.surface === 'terminal' ? null : $.ui.resolve(e).Svg
    const isTerminal = Svg === null

    const bar = (percent: number) => (
      <Box
        width="100%"
        height={isTerminal ? 1 : 0.3}
        backgroundColor={isTerminal ? 'userMessageBackground' : 'promptBorder'}
      >
        {percent > 0 && (
          <Box
            width={`${percent}%`}
            height={isTerminal ? 1 : 0.3}
            backgroundColor={isOld ? 'inactive' : '#3b82f6'}
          />
        )}
      </Box>
    )

    const panel = (
      <Box flexDirection="column" gap={isTerminal ? undefined : 'sm'} paddingX={1}>
        <Box justifyContent="space-between" alignItems="center" gap="sm">
          <Text weight="semibold" wrap="truncate-end">
            Plan usage limits
          </Text>
          <Box alignItems="center" gap="sm">
            <Text dimColor size="caption" wrap="truncate-end">
              {status}
            </Text>
            {Svg === null ? (
              <Button key="refresh" label="Refresh" onPress={() => refresh($)} />
            ) : (
              <Button
                key="refresh"
                plain
                label={isBusy ? 'Checking usage…' : 'Refresh usage'}
                onPress={() => refresh($)}
              >
                <Svg source={REFRESH_SVG} width={14} height={14} alt="Refresh" />
              </Button>
            )}
          </Box>
        </Box>
        {error !== null && (
          <Text color="error">
            Usage check failed at {timeText(error.at, now)}: {error.message}
          </Text>
        )}
        {error?.raw?.map(line => <Text color="error">{line}</Text>)}
        {isStale && error === null && (
          <Text color="warning">
            Could not get new numbers (offline, or the usage service did not answer).
          </Text>
        )}
        {reading?.rows.map(row => (
          <Box flexDirection="column">
            <Box justifyContent="space-between" gap="sm">
              <Text dimColor={isOld} wrap="truncate-end">
                {limitName(row.label)}
              </Text>
              <Box gap="sm">
                {row.resets !== '' && (
                  <Text dimColor wrap="truncate-end">
                    Resets {resetText(row.resets, now)}
                  </Text>
                )}
                <Text tabular dimColor={isOld}>
                  {whole(row.percent)}%
                </Text>
              </Box>
            </Box>
            {bar(whole(row.percent))}
          </Box>
        ))}
        {reading?.raw.map(line => <Text dimColor={isOld}>{line}</Text>)}
      </Box>
    )

    return (
      <Box flexDirection="column">
        {await next(e)}
        {open && panel}
        {!hasFooter && (
          <Box justifyContent="flex-end">
            <Button
              key="toggle"
              plain
              label={await weeklyLabel($)}
              onPress={() => toggle($)}
            />
          </Box>
        )}
      </Box>
    )
  })

  // The control itself, in the footer row under the prompt, which draws text.
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    if ((await $.env.get('WEEKLY_USAGE_CHILD')) !== undefined) {
      return next(e)
    }

    const { Box, Button } = $.ui.resolve(e)

    return (
      <Box flexDirection="row" gap={1}>
        {await next(e)}
        <Button
          key="toggle"
          plain
          label={await weeklyLabel($)}
          onPress={() => toggle($)}
        />
      </Box>
    )
  })
}
