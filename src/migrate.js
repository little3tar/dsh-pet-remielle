import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const baseline = '0.4.9'
const stable = /^\d+\.\d+\.\d+$/

function supported(version) {
  if (!stable.test(version)) return false
  const current = version.split('.').map(Number)
  const minimum = baseline.split('.').map(Number)
  const index = current.findIndex((value, position) => value !== minimum[position])
  return index === -1 || current[index] > minimum[index]
}

export async function migrateToUpstream({ personal, profileDir, manager, editor, stopDesktop }) {
  const upstream = personal.split('/')[1]
  const bundles = async () => {
    const list = await manager.listBundles({ names: [personal, upstream] })
    return [personal, upstream].map(name => list.find(item => item.name === name))
  }
  const entryFor = name => editor.entries().find(entry => entry.options.id === upstream && entry.options.name === name)
  const select = async (name, enabled) => {
    const result = await manager.setBundleEnabled(name, enabled)
    if (result.application !== 'applied') throw new Error()
  }
  let switching = false
  let message = '当前环境不支持自动迁移，请在本机使用支持热重载的 DSH 插件管理器，或查看手动迁移说明。'
  try {
    if (!profileDir || !editor?.edit || !editor.entries || !manager?.setBundleEnabled ||
      await realpath(dirname(editor.documentPath)) !== await realpath(profileDir)) throw new Error()
    const [source, target] = await bundles()
    if (!source?.enabled || source.update !== 'registry' || target?.enabled || !entryFor(personal)) throw new Error()
    if (target && (target.update !== 'registry' || !stable.test(target.version))) {
      return { ok: false, output: '已存在非标准上游安装，请在 DSH 插件页面检查，未替换已有安装。' }
    }
    message = '准备上游包失败，请检查插件源和网络，或在插件管理器安装上游包并保持停用后重试。'
    if (!target) {
      const result = await manager.installBundle(`${upstream}@${baseline}`, {
        enabled: false, expected: { name: upstream, version: baseline },
      })
      if (result.application !== 'applied') throw new Error()
    } else if (!supported(target.version)) {
      const update = await manager.updateBundle(upstream, baseline)
      if (update.result.application !== 'applied') throw new Error()
    }
    const [active, ready] = await bundles()
    if (!active?.enabled || !ready?.installed || ready.enabled || ready.error || ready.update !== 'registry' ||
      !supported(ready.version)) throw new Error()
    message = '无法备份桌宠设置，请检查当前配置和写入权限。'
    const original = entryFor(personal)
    const settings = structuredClone(original.options.config ?? {})
    if (settings.platformToken) {
      return { ok: false, output: '旧配置仍含平台令牌。请先将其转存到 DSH 凭据中心并清除旧配置中的令牌，再重试。' }
    }
    const backup = await mkdtemp(join(profileDir, 'remielle-backup-'))
    await writeFile(join(backup, 'settings.json'), JSON.stringify(settings, null, 2), { mode: 0o600, flag: 'wx' })
    message = '桌宠窗口未正常关闭，或设置发生了变化，请稍后重试。'
    await stopDesktop()
    if (entryFor(personal) !== original || !isDeepStrictEqual(original.options.config ?? {}, settings)) throw new Error()
    message = 'DSH 未能切换至上游，请确认支持热重载并检查插件状态。'
    switching = true
    await select(personal, false)
    await select(upstream, true)
    const next = entryFor(upstream)
    if (!next?.fiber || entryFor(personal)) throw new Error()
    if (!isDeepStrictEqual(next.options.config ?? {}, settings)) {
      message = '上游配置无法写入，请检查是否有其他配置覆盖。'
      await editor.edit(next, (current, inherited) => {
        if (!isDeepStrictEqual(current, inherited) && !isDeepStrictEqual(current, settings)) {
          message = '上游已保存其他设置，未覆盖。请按迁移说明手动合并。'
          throw new Error()
        }
        return settings
      })
    }
    const migrated = entryFor(upstream)
    if (!migrated?.fiber || !isDeepStrictEqual(migrated.options.config ?? {}, settings)) throw new Error()
    return { ok: true, output: `已启用 ${upstream} ${ready.version}，设置已迁移。个人版已停用并保留，确认正常后可自行卸载。` }
  } catch {
    if (!switching) return { ok: false, output: message }
    try {
      const [source, target] = await bundles()
      if (target?.enabled) await select(upstream, false)
      if (!source?.enabled) await select(personal, true)
      if (!entryFor(personal)?.fiber) throw new Error()
      return { ok: false, output: `${message} 已恢复个人版。` }
    } catch {
      return { ok: false, output: `${message} 未能确认自动恢复，请在插件管理器停用上游、启用个人版并重启 DSH。` }
    }
  }
}
