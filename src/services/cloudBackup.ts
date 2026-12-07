/**
 * 云端备份：把整库备份的 zip 传到 GitHub 仓库（Contents API），也能列出、下载和删除。
 *
 * 用的是你自己的 token，存在本机设置里。网页版直连 api.github.com（GitHub 允许跨域），
 * 桌面版同样是普通 fetch。只有点了按钮才会发请求，没有后台同步。
 */

const API = 'https://api.github.com'
/** Contents API 传大文件不稳，超过这个大小就提醒改用本地备份 */
const MAX_UPLOAD_BYTES = 45 * 1024 * 1024

export interface CloudBackupConfig {
  /** owner/repo */
  repo: string
  branch: string
  /** 仓库里的目录，可以留空（放在根目录） */
  dir: string
  token: string
}

export interface CloudBackupFile {
  name: string
  path: string
  size: number
  /** 仓库里最后一次提交的时间 */
  updatedAt: string
  sha: string
}

export interface CloudRepoInfo {
  login: string
  repo: string
  private: boolean
  defaultBranch: string
  branch: string
  /** token 能不能读写仓库内容（公开仓库只读也能通过检查） */
  canWrite: boolean
}

export class CloudError extends Error {}

interface GitHubFileItem {
  name: string
  path: string
  size: number
  sha: string
  type: string
}

function authHeaders(token: string, accept = 'application/vnd.github+json'): Record<string, string> {
  const headers: Record<string, string> = { Accept: accept, 'X-GitHub-Api-Version': '2022-11-28' }
  const key = token.trim()
  if (key) headers.Authorization = `Bearer ${key}`
  return headers
}

/** 把用户填的仓库写成 owner/repo；允许直接粘贴仓库链接 */
export function parseRepo(input: string): { owner: string; repo: string } {
  const raw = input
    .trim()
    .replace(/^(https?:\/\/)?(www\.)?github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '')
  const parts = raw.split('/').filter(Boolean)
  if (parts.length !== 2) throw new CloudError('仓库要填成「用户名/仓库名」，例如 liuyunyun1hao/rolecard-editor')
  const [owner, repo] = parts
  if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(repo)) {
    throw new CloudError('仓库名只能用字母、数字、- _ .，GitHub 本身也不支持中文仓库名')
  }
  return { owner, repo }
}

/** 目录路径逐段编码，保留 / */
function encodePath(path: string): string {
  return path
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

function errorText(status: number, body: string): string {
  let message = ''
  try {
    message = (JSON.parse(body) as { message?: string }).message ?? ''
  } catch {
    message = body.slice(0, 120)
  }
  if (status === 401) return 'token 无效或已过期，请重新生成'
  if (status === 403) return '没有权限：token 需要 Contents 的读写权限（经典 token 勾 repo）'
  if (status === 404) return `找不到仓库或路径${message ? `（${message}）` : ''}`
  if (status === 409) return '仓库状态冲突，刷新后再试'
  if (status === 413) return '备份文件太大'
  if (status === 422) return `GitHub 拒绝了这次请求${message ? `（${message}）` : ''}`
  return `GitHub 返回 ${status}${message ? `：${message}` : ''}`
}

async function request(url: string, config: CloudBackupConfig, init: RequestInit = {}): Promise<Response> {
  const extra = (init.headers ?? {}) as Record<string, string>
  const accept = extra.Accept ?? 'application/vnd.github+json'
  try {
    return await fetch(url, { ...init, headers: { ...authHeaders(config.token, accept), ...extra } })
  } catch {
    throw new CloudError('连不上 GitHub，检查一下网络')
  }
}

async function requestJson<T>(url: string, config: CloudBackupConfig, init: RequestInit = {}): Promise<T> {
  const response = await request(url, config, init)
  const text = await response.text()
  if (!response.ok) throw new CloudError(errorText(response.status, text))
  return (text ? JSON.parse(text) : null) as T
}

/** 测试连接：看到账号、仓库和分支是否都对，以及有没有写权限 */
export async function checkCloudBackup(config: CloudBackupConfig): Promise<CloudRepoInfo> {
  if (!config.token.trim()) throw new CloudError('先填一个 GitHub token')
  const { owner, repo } = parseRepo(config.repo)
  const branch = config.branch.trim() || 'main'

  const user = await requestJson<{ login: string }>(`${API}/user`, config)
  const info = await requestJson<{ full_name: string; private: boolean; default_branch: string; permissions?: { push?: boolean } }>(
    `${API}/repos/${owner}/${repo}`,
    config,
  )
  const branchInfo = await requestJson<{ name: string }>(`${API}/repos/${owner}/${repo}/branches/${encodeURIComponent(branch)}`, config)
  return {
    login: user.login,
    repo: info.full_name,
    private: info.private,
    defaultBranch: info.default_branch,
    branch: branchInfo.name,
    canWrite: info.permissions?.push ?? false,
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = []
  const chunk = 0x2000
  for (let i = 0; i < bytes.length; i += chunk) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunk)))
  }
  return btoa(parts.join(''))
}

/** 备份文件名：带本地时间，按名字排序就是时间顺序 */
export function backupFileName(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  return `rolecard-backup-${stamp}.zip`
}

/** 上传一份 zip 备份，返回它在仓库里的路径 */
export async function uploadCloudBackup(
  config: CloudBackupConfig,
  bytes: Uint8Array,
  fileName = backupFileName(),
): Promise<{ path: string; size: number }> {
  if (bytes.byteLength > MAX_UPLOAD_BYTES) {
    throw new CloudError(`备份有 ${(bytes.byteLength / 1024 / 1024).toFixed(1)} MB，超过 45 MB 传不上去，请先下载到本地`)
  }
  const { owner, repo } = parseRepo(config.repo)
  const path = [config.dir.trim().replace(/^\/+|\/+$/g, ''), fileName].filter(Boolean).join('/')
  const body = JSON.stringify({
    message: `backup: ${fileName}`,
    content: bytesToBase64(bytes),
    branch: config.branch.trim() || undefined,
  })
  await requestJson(`${API}/repos/${owner}/${repo}/contents/${encodePath(path)}`, config, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body,
  })
  return { path, size: bytes.byteLength }
}

/** 目录里已有的备份，最新的在前；目录还不存在时返回空数组 */
export async function listCloudBackups(config: CloudBackupConfig): Promise<CloudBackupFile[]> {
  const { owner, repo } = parseRepo(config.repo)
  const dir = config.dir.trim().replace(/^\/+|\/+$/g, '')
  if (!dir) throw new CloudError('为了不把仓库根目录弄乱，请填一个备份目录，例如 backups')
  const ref = config.branch.trim() || 'main'
  const url = `${API}/repos/${owner}/${repo}/contents/${encodePath(dir)}?ref=${encodeURIComponent(ref)}`
  const response = await request(url, config)
  if (response.status === 404) return []
  const text = await response.text()
  if (!response.ok) throw new CloudError(errorText(response.status, text))
  const items = JSON.parse(text) as GitHubFileItem[] | GitHubFileItem
  if (!Array.isArray(items)) throw new CloudError('备份目录里不是文件列表')
  const files = items
    .filter((item) => item.type === 'file' && item.name.toLowerCase().endsWith('.zip'))
    .map((item) => ({
      name: item.name,
      path: item.path,
      size: item.size,
      updatedAt: backupTimeOf(item.name),
      sha: item.sha,
    }))
  return files.sort((a, b) => b.name.localeCompare(a.name))
}

/** 从文件名里读出备份时间（rolecard-backup-20261207-123456.zip），读不出就用空串 */
function backupTimeOf(name: string): string {
  const match = /(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(name)
  if (!match) return ''
  const [, y, mo, d, h, mi, s] = match
  return `${y}-${mo}-${d} ${h}:${mi}:${s}`
}

/** 下载仓库里的一份备份 */
export async function downloadCloudBackup(config: CloudBackupConfig, path: string): Promise<Uint8Array> {
  const { owner, repo } = parseRepo(config.repo)
  const ref = config.branch.trim() || 'main'
  const url = `${API}/repos/${owner}/${repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`
  const response = await request(url, config, { headers: { Accept: 'application/vnd.github.raw' } })
  if (!response.ok) throw new CloudError(errorText(response.status, await response.text()))
  return new Uint8Array(await response.arrayBuffer())
}

/** 删掉仓库里的一份备份（REST 删除需要文件的 sha） */
export async function deleteCloudBackup(config: CloudBackupConfig, file: CloudBackupFile): Promise<void> {
  const { owner, repo } = parseRepo(config.repo)
  await requestJson(`${API}/repos/${owner}/${repo}/contents/${encodePath(file.path)}`, config, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: `backup: 删除 ${file.name}`,
      sha: file.sha,
      branch: config.branch.trim() || undefined,
    }),
  })
}
