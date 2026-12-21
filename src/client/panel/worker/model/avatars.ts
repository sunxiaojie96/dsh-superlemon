/**
 * Worker 头像。
 *
 * 头像文件在 dsh-superlemon/assets/worker-imgs/，构建时由 esbuild 的 dataurl
 * loader 内联进客户端 bundle，所以这里直接静态 import，运行时不需要再发请求。
 * 空字符串或未知 id 返回 null，由调用方显示 Bot 图标；用户上传的文件头像优先。
 */

import apple from '../../../../../assets/worker-imgs/apple.png'
import hajimi from '../../../../../assets/worker-imgs/hajimi.png'
import lemon from '../../../../../assets/worker-imgs/lemon.png'
import mango from '../../../../../assets/worker-imgs/mango.png'
import rose from '../../../../../assets/worker-imgs/rose.png'
import trader from '../../../../../assets/worker-imgs/trader.png'

export interface WorkerAvatar {
  id: string
  src: string
}

export const WORKER_AVATARS: readonly WorkerAvatar[] = [
  { id: 'lemon', src: lemon },
  { id: 'apple', src: apple },
  { id: 'rose', src: rose },
  { id: 'mango', src: mango },
  { id: 'trader', src: trader },
  { id: 'hajimi', src: hajimi },
]

const AVATAR_SRC = new Map(WORKER_AVATARS.map((avatar) => [avatar.id, avatar.src]))

/** 头像 id 转 data URL；空串或未知 id 返回 null，由调用方显示 Bot 图标。 */
export function avatarSrcOf(id: string): string | null {
  if (id === '') return null
  return AVATAR_SRC.get(id) ?? null
}
