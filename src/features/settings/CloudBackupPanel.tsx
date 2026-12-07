/**
 * 设置页的“云端备份”：把整库备份的 zip 传到自己的 GitHub 仓库，也能列出来恢复或删掉。
 */
import { CloudDownloadIcon, CloudUploadIcon, EyeIcon, EyeOffIcon, LoaderIcon, PlugZapIcon, Trash2Icon } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { toast } from 'sonner'
import { confirm } from '@/components/confirm'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { downloadBlob } from '@/lib/files'
import { formatBytes, formatTime } from '@/lib/format'
import { useSettings } from '@/lib/settings'
import { exportBackup, restoreBackup } from '@/services/backup'
import {
  backupFileName,
  checkCloudBackup,
  CloudError,
  deleteCloudBackup,
  downloadCloudBackup,
  listCloudBackups,
  uploadCloudBackup,
  type CloudBackupFile,
  type CloudRepoInfo,
} from '@/services/cloudBackup'

function errorText(error: unknown): string {
  return error instanceof CloudError || error instanceof Error ? error.message : String(error)
}

export function CloudBackupPanel() {
  const settings = useSettings()
  const ids = useId()
  const [showToken, setShowToken] = useState(false)
  const [busy, setBusy] = useState<'check' | 'upload' | 'list' | 'restore' | 'delete' | null>(null)
  const [info, setInfo] = useState<CloudRepoInfo | null>(null)
  const [files, setFiles] = useState<CloudBackupFile[] | null>(null)

  const config = {
    repo: settings.cloudRepo,
    branch: settings.cloudBranch,
    dir: settings.cloudDir,
    token: settings.cloudToken,
  }

  const configured = Boolean(config.repo.trim() && config.token.trim())

  const run = async <T,>(kind: NonNullable<typeof busy>, task: () => Promise<T>, success?: (value: T) => string): Promise<T | null> => {
    setBusy(kind)
    try {
      const value = await task()
      if (success) toast.success(success(value))
      return value
    } catch (error) {
      toast.error(errorText(error))
      return null
    } finally {
      setBusy(null)
    }
  }

  const check = () =>
    run(
      'check',
      () => checkCloudBackup(config),
      (result) => `连接正常：${result.login} · ${result.repo}${result.private ? '' : '（公开仓库）'} · 分支 ${result.branch}`,
    ).then((result) => {
      if (result) setInfo(result)
    })

  const refresh = async (): Promise<CloudBackupFile[] | null> => {
    if (!configured) return null
    return run('list', () => listCloudBackups(config)).then((result) => {
      if (result) setFiles(result)
      return result
    })
  }

  // 配好之后自动读一次列表，省得再点一下
  useEffect(() => {
    if (!configured) {
      setFiles(null)
      return
    }
    let alive = true
    void listCloudBackups(config)
      .then((result) => {
        if (alive) setFiles(result)
      })
      .catch(() => {
        // 打开设置页时静默失败，用户点按钮时再提示具体错误
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configured, settings.cloudRepo, settings.cloudBranch, settings.cloudDir, settings.cloudToken])

  const upload = async () => {
    setBusy('upload')
    try {
      const { bytes, cards, lorebooks } = await exportBackup()
      const name = backupFileName()
      const result = await uploadCloudBackup(config, bytes, name)
      settings.set({ lastCloudBackupAt: Date.now() })
      toast.success(`已上传 ${name}（${cards} 张卡、${lorebooks} 本世界书，${formatBytes(result.size)}）`)
      await refresh()
    } catch (error) {
      toast.error(`云端备份失败：${errorText(error)}`)
    } finally {
      setBusy(null)
    }
  }

  const restore = async (file: CloudBackupFile) => {
    const replace = await confirm({
      title: `从 ${file.name} 恢复？`,
      description: '“清空后恢复”会先删除当前所有数据；选“取消”则合并恢复（同一张卡以备份为准，其他保留）。',
      confirmText: '清空后恢复',
      destructive: true,
    })
    setBusy('restore')
    try {
      const bytes = await downloadCloudBackup(config, file.path)
      const result = await restoreBackup(bytes, replace ? 'replace' : 'merge')
      toast.success(`已恢复 ${result.cards} 张卡、${result.lorebooks} 本世界书`)
    } catch (error) {
      toast.error(`恢复失败：${errorText(error)}`)
    } finally {
      setBusy(null)
    }
  }

  const download = (file: CloudBackupFile) => {
    void run(
      'restore',
      async () => {
        const bytes = await downloadCloudBackup(config, file.path)
        downloadBlob(bytes, file.name, 'application/zip')
      },
      () => `已下载 ${file.name}`,
    )
  }

  const remove = async (file: CloudBackupFile) => {
    const ok = await confirm({
      title: `删除云端的 ${file.name}？`,
      description: '只删仓库里的这份备份，本机的卡片不受影响。',
      confirmText: '删除',
      destructive: true,
    })
    if (!ok) return
    setBusy('delete')
    try {
      await deleteCloudBackup(config, file)
      toast.success('已删除')
      await refresh()
    } catch (error) {
      toast.error(`删除失败：${errorText(error)}`)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5 sm:col-span-2">
          <Label htmlFor={`${ids}-repo`}>仓库</Label>
          <Input
            id={`${ids}-repo`}
            value={settings.cloudRepo}
            placeholder="liuyunyun1hao/rolecard-editor"
            onChange={(e) => settings.set({ cloudRepo: e.target.value })}
          />
          <p className="text-xs text-muted-foreground">填「用户名/仓库名」，也可以直接粘贴仓库链接。GitHub 不支持中文仓库名。</p>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${ids}-branch`}>分支</Label>
          <Input id={`${ids}-branch`} value={settings.cloudBranch} placeholder="main" onChange={(e) => settings.set({ cloudBranch: e.target.value })} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${ids}-dir`}>目录</Label>
          <Input id={`${ids}-dir`} value={settings.cloudDir} placeholder="backups" onChange={(e) => settings.set({ cloudDir: e.target.value })} />
        </div>
        <div className="flex flex-col gap-1.5 sm:col-span-2">
          <Label htmlFor={`${ids}-token`}>GitHub token</Label>
          <div className="flex gap-2">
            <Input
              id={`${ids}-token`}
              type={showToken ? 'text' : 'password'}
              autoComplete="off"
              value={settings.cloudToken}
              placeholder="ghp_… 或 github_pat_…"
              onChange={(e) => settings.set({ cloudToken: e.target.value })}
            />
            <Button variant="outline" size="icon" onClick={() => setShowToken(!showToken)} aria-label={showToken ? '隐藏' : '显示'}>
              {showToken ? <EyeOffIcon /> : <EyeIcon />}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            token 只存在这个浏览器里，不会发给别人。经典 token 勾 <code>repo</code>，细粒度 token 给这个仓库 Contents 的读写权限。公开仓库里的备份谁都能看到，卡片不想外露就用私有仓库。
          </p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={check} disabled={!configured || busy !== null}>
          {busy === 'check' ? <LoaderIcon className="animate-spin" /> : <PlugZapIcon />} 测试连接
        </Button>
        <Button onClick={upload} disabled={!configured || busy !== null}>
          {busy === 'upload' ? <LoaderIcon className="animate-spin" /> : <CloudUploadIcon />} 立即备份到云端
        </Button>
        <Button variant="outline" onClick={() => void refresh()} disabled={!configured || busy !== null}>
          {busy === 'list' ? <LoaderIcon className="animate-spin" /> : <CloudDownloadIcon />} 刷新列表
        </Button>
      </div>

      <p className="text-xs text-muted-foreground">
        上次云端备份：{settings.lastCloudBackupAt ? formatTime(settings.lastCloudBackupAt) : '从未备份'}
        {info && (
          <>
            {' · '}
            <span className={info.canWrite ? 'text-emerald-600' : 'text-amber-600'}>{info.canWrite ? '有写权限' : '只读权限，传不上去'}</span>
          </>
        )}
      </p>

      {files && files.length > 0 && (
        <div className="flex flex-col divide-y rounded-lg border">
          {files.map((file) => (
            <div key={file.sha} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <div className="flex min-w-0 flex-col">
                <span className="truncate font-medium">{file.name}</span>
                <span className="text-xs text-muted-foreground">
                  {file.updatedAt || '时间未知'} · {formatBytes(file.size)}
                </span>
              </div>
              <div className="flex gap-1">
                <Button size="xs" variant="outline" onClick={() => void restore(file)} disabled={busy !== null}>
                  恢复
                </Button>
                <Button size="xs" variant="outline" onClick={() => download(file)} disabled={busy !== null}>
                  下载
                </Button>
                <Button size="xs" variant="ghost" onClick={() => void remove(file)} disabled={busy !== null} aria-label={`删除 ${file.name}`}>
                  <Trash2Icon />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
      {files && files.length === 0 && <p className="text-sm text-muted-foreground">这个目录里还没有备份，点「立即备份到云端」传第一份。</p>}

      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Badge variant="secondary">提示</Badge>
        备份包就是「备份全部数据」那个 zip，内含全部卡片、头像和世界书；旧备份不会自动删除，可以在这里手动清理。
      </div>
    </div>
  )
}
