import { afterEach, describe, expect, it, vi } from 'vitest'
import { backupFileName, checkCloudBackup, CloudError, downloadCloudBackup, listCloudBackups, parseRepo, uploadCloudBackup } from '../../src/services/cloudBackup'

const CONFIG = { repo: 'liuyunyun1hao/rolecard-editor', branch: 'main', dir: 'backups', token: 'ghp_test' }

function mockFetch(handler: (url: string, init?: RequestInit) => Response) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url, init })
      return Promise.resolve(handler(url, init))
    }),
  )
  return calls
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

afterEach(() => vi.unstubAllGlobals())

describe('parseRepo', () => {
  it('接受 owner/repo、链接和 .git 后缀', () => {
    expect(parseRepo('liuyunyun1hao/rolecard-editor')).toEqual({ owner: 'liuyunyun1hao', repo: 'rolecard-editor' })
    expect(parseRepo('https://github.com/liuyunyun1hao/rolecard-editor.git')).toEqual({ owner: 'liuyunyun1hao', repo: 'rolecard-editor' })
    expect(parseRepo('  github.com/liuyunyun1hao/rolecard-editor/ ')).toEqual({ owner: 'liuyunyun1hao', repo: 'rolecard-editor' })
  })

  it('中文仓库名和格式不对时给出提示', () => {
    expect(() => parseRepo('刘云云一号')).toThrow(CloudError)
    expect(() => parseRepo('刘云云一号/角色卡')).toThrow(/中文仓库名/)
    expect(() => parseRepo('a/b/c')).toThrow(/用户名\/仓库名/)
  })
})

describe('backupFileName', () => {
  it('按本地时间生成，可排序', () => {
    expect(backupFileName(new Date(2026, 11, 7, 9, 5, 3))).toBe('rolecard-backup-20261207-090503.zip')
  })
})

describe('uploadCloudBackup', () => {
  it('把 zip 以 base64 传到目录里', async () => {
    const calls = mockFetch(() => json({ content: { path: 'backups/x.zip' } }, 201))
    const result = await uploadCloudBackup(CONFIG, new Uint8Array([1, 2, 3, 250]), 'rolecard-backup-20261207-090503.zip')
    expect(result.path).toBe('backups/rolecard-backup-20261207-090503.zip')
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://api.github.com/repos/liuyunyun1hao/rolecard-editor/contents/backups/rolecard-backup-20261207-090503.zip')
    expect(calls[0].init?.method).toBe('PUT')
    const body = JSON.parse(String(calls[0].init?.body)) as { content: string; branch: string; message: string }
    expect(body.branch).toBe('main')
    expect(body.message).toContain('rolecard-backup')
    expect(atob(body.content)).toBe('\u0001\u0002\u0003ú')
  })

  it('token 无效时提示重新生成', async () => {
    mockFetch(() => json({ message: 'Bad credentials' }, 401))
    await expect(uploadCloudBackup(CONFIG, new Uint8Array([1]))).rejects.toThrow(/token 无效/)
  })

  it('超过 45 MB 直接拒绝', async () => {
    const big = new Uint8Array(46 * 1024 * 1024)
    await expect(uploadCloudBackup(CONFIG, big)).rejects.toThrow(/超过 45 MB/)
  })
})

describe('listCloudBackups', () => {
  it('只留 zip，最新的排前面', async () => {
    mockFetch(() =>
      json([
        { name: 'rolecard-backup-20261201-080000.zip', path: 'backups/rolecard-backup-20261201-080000.zip', size: 10, sha: 'a', type: 'file' },
        { name: 'rolecard-backup-20261207-090503.zip', path: 'backups/rolecard-backup-20261207-090503.zip', size: 20, sha: 'b', type: 'file' },
        { name: 'notes.md', path: 'backups/notes.md', size: 1, sha: 'c', type: 'file' },
      ]),
    )
    const files = await listCloudBackups(CONFIG)
    expect(files.map((f) => f.sha)).toEqual(['b', 'a'])
    expect(files[0].updatedAt).toBe('2026-12-07 09:05:03')
  })

  it('目录还不存在时返回空列表', async () => {
    mockFetch(() => json({ message: 'Not Found' }, 404))
    await expect(listCloudBackups(CONFIG)).resolves.toEqual([])
  })

  it('目录留空时提醒填目录', async () => {
    await expect(listCloudBackups({ ...CONFIG, dir: ' ' })).rejects.toThrow(/备份目录/)
  })
})

describe('downloadCloudBackup', () => {
  it('取回原始字节', async () => {
    const calls = mockFetch(() => new Response(new Uint8Array([80, 75, 3, 4])))
    const bytes = await downloadCloudBackup(CONFIG, 'backups/rolecard-backup-20261207-090503.zip')
    expect(Array.from(bytes)).toEqual([80, 75, 3, 4])
    expect(calls[0].url).toContain('?ref=main')
    const headers = calls[0].init?.headers as Record<string, string> | undefined
    expect(headers?.Accept).toBe('application/vnd.github.raw')
  })
})

describe('checkCloudBackup', () => {
  it('返回账号、仓库和分支', async () => {
    mockFetch((url) => {
      if (url.endsWith('/user')) return json({ login: 'liuyunyun1hao' })
      if (url.endsWith('/branches/main')) return json({ name: 'main' })
      return json({ full_name: 'liuyunyun1hao/rolecard-editor', private: false, default_branch: 'main', permissions: { push: true } })
    })
    await expect(checkCloudBackup(CONFIG)).resolves.toMatchObject({
      login: 'liuyunyun1hao',
      repo: 'liuyunyun1hao/rolecard-editor',
      branch: 'main',
      canWrite: true,
    })
  })
})
