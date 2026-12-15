-- vexel.lua — the M165 Neovim thin client (milestones/M165.md).
--
-- "Neovim Lua plugin" / "Commands: attach selection, buffer, diagnostics,
-- diff; apply patches."
--
-- Thin client over the companion protocol: every command shells out to
-- the M146 `vexel` CLI (`vexel editor …`, the CLI/LSP-style protocol) —
-- no second daemon, no second wire vocabulary, no page code. The core
-- engine (packages/core/src/terminal-editors.ts) plans each command onto
-- the same wire methods the VS Code and JetBrains flavors use; the
-- composer never auto-sends (M96).
--
-- Install: drop into ~/.config/nvim/lua/vexel.lua (or a runtimepath
-- plugin dir) and `require('vexel').setup()` from init.lua. Requires the
-- `vexel` CLI on PATH and a running companion daemon (`vexel-companion
-- daemon`).

local M = {}

-- The companion CLI command (override in setup if it is not on PATH).
local CLI = 'vexel'

local config = { cli = nil }

function M.setup(opts)
  opts = opts or {}
  if type(opts.cli) == 'string' and #opts.cli > 0 then
    config.cli = opts.cli
  end
  M.register_commands()
end

--- Run one `vexel editor …` invocation; returns exit code and stderr.
local function vexel(args)
  local argv = { config.cli or CLI, 'editor' }
  for _, arg in ipairs(args) do
    argv[#argv + 1] = arg
  end
  local output = vim.fn.system(argv)
  local code = vim.v.shell_error
  if code ~= 0 then
    vim.notify('vexel: ' .. output, vim.log.levels.ERROR)
  end
  return code, output
end

-- attach-selection: the visual selection rides --path/--start/--end/--text
-- (LSP-style 0-based l:c positions, exactly the M163 grammar).
local function attach_selection()
  local buf = vim.api.nvim_get_current_buf()
  local path = vim.fn.fnamemodify(vim.api.nvim_buf_get_name(buf), ':.')
  local start_pos = vim.fn.getpos("'<")
  local end_pos = vim.fn.getpos("'>")
  local lines = vim.api.nvim_buf_get_lines(buf, start_pos[2] - 1, end_pos[2], false)
  if #lines == 0 then
    vim.notify('vexel: empty selection', vim.log.levels.WARN)
    return
  end
  local text = table.concat(lines, '\n')
  local start_char = (start_pos[2] == end_pos[2]) and (start_pos[3] - 1) or 0
  local end_char = (start_pos[2] == end_pos[2]) and (end_pos[3] - 1) or #(lines[#lines] or '')
  vexel({
    'attach-selection',
    '--path', path,
    '--start', (start_pos[2] - 1) .. ':' .. start_char,
    '--end', (end_pos[2] - 1) .. ':' .. end_char,
    '--text', text,
  })
end

-- attach-buffer: the whole buffer is the selection from L1 to L<last>;
-- the core engine composes the same payload the M163 selection uses.
local function attach_buffer()
  local buf = vim.api.nvim_get_current_buf()
  local path = vim.fn.fnamemodify(vim.api.nvim_buf_get_name(buf), ':.')
  local text = table.concat(vim.api.nvim_buf_get_lines(buf, 0, -1, false), '\n')
  vexel({ 'attach-buffer', '--path', path, '--text', text })
end

-- attach-diagnostics: the LSP-style JSON payload over --params (the
-- telemetry-free grammar is enforced core-side, fail-closed).
local function attach_diagnostics()
  local buf = vim.api.nvim_get_current_buf()
  local path = vim.fn.fnamemodify(vim.api.nvim_buf_get_name(buf), ':.')
  local items = {}
  for _, d in ipairs(vim.diagnostic.get(buf)) do
    local severity = ({ [1] = 'error', [2] = 'warning', [3] = 'info' })[d.severity] or 'info'
    items[#items + 1] = {
      severity = severity,
      path = path,
      line = d.lnum,
      message = d.message,
    }
  end
  if #items == 0 then
    vim.notify('vexel: no diagnostics on this buffer', vim.log.levels.WARN)
    return
  end
  vexel({ 'attach-diagnostics', '--params', vim.json.encode({ diagnostics = items }) })
end

-- attach-diff: the git mode rides --mode (unstaged default); range mode
-- carries --ref (the safe-ref grammar is enforced core-side).
local function attach_diff(mode)
  local buf = vim.api.nvim_get_current_buf()
  local path = vim.fn.fnamemodify(vim.api.nvim_buf_get_name(buf), ':.')
  local args = { 'attach-diff', '--path', path, '--mode', mode or 'unstaged' }
  if mode == 'range' then
    local ref = vim.fn.input('vexel: diff range ref: ')
    if #ref == 0 then
      return
    end
    args[#args + 1] = '--ref'
    args[#args + 1] = ref
  end
  vexel(args)
end

-- apply patches: pending lists, patch claims and renders the unified
-- patch into a scratch buffer, resolve confirms (the fingerprint IS the
-- editor ack — the SAME gate the other flavors use).
local function apply_pending()
  local _, output = vexel({ 'apply-pending' })
  vim.notify('vexel apply pending: ' .. output, vim.log.levels.INFO)
end

local function apply_patch(id)
  local _, output = vexel({ 'apply-patch', '--id', id })
  if vim.v.shell_error ~= 0 then
    return
  end
  local lines = vim.split(output, '\n', { plain = true })
  local scratch = vim.api.nvim_create_buf(false, true)
  vim.api.nvim_buf_set_lines(scratch, 0, -1, false, lines)
  vim.api.nvim_buf_set_name(scratch, 'vexel-apply-patch://' .. id)
  vim.api.nvim_win_set_buf(0, scratch)
  vim.notify('vexel: apply the patch, then :VexelApplyResolve ' .. id, vim.log.levels.INFO)
end

local function apply_resolve(id, ok, fingerprint)
  local args = { 'apply-resolve', '--id', id }
  args[#args + 1] = ok and '--ok' or '--fail'
  if fingerprint and #fingerprint > 0 then
    args[#args + 1] = '--fingerprint'
    args[#args + 1] = fingerprint
  end
  vexel(args)
end

function M.register_commands()
  local commands = {
    { 'VexelAttachSelection', attach_selection, { range = true } },
    { 'VexelAttachBuffer', attach_buffer, {} },
    { 'VexelAttachDiagnostics', attach_diagnostics, {} },
    { 'VexelAttachDiff', function(opts) attach_diff(opts.args ~= '' and opts.args or nil) end, { nargs = '?' } },
    { 'VexelApplyPending', apply_pending, {} },
    { 'VexelApplyPatch', function(opts) apply_patch(opts.args) end, { nargs = 1 } },
    { 'VexelApplyResolve', function(opts)
      local parts = vim.split(opts.args, ' ', { plain = true, trimempty = true })
      apply_resolve(parts[1] or '', parts[2] ~= 'fail', parts[3])
    end, { nargs = '+' } },
  }
  for _, cmd in ipairs(commands) do
    vim.api.nvim_create_user_command(cmd[1], cmd[2], cmd[3])
  end
end

return M
