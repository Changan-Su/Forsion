/**
 * `ctx.base` 的只读数据(方案 4.9)。第 3 步实现;第 1 步只定形状。
 *
 * 读的是磁盘上那一刻的快照,不走原插件自己的读取路径(开了跨设备同步的那份 JSON 走原路径会触发拉取 / 上传,
 * 「只读」就变成了写)。读失败报错,不当成空的往下走。不给写:原插件把数据放在内存里整份写回,外面写进去要么被盖掉、
 * 要么盖掉它没存的改动。系统钥匙串(`ctx.secrets`)和宿主拿着的账号通道一律不给。
 * 第 1 期:不是本机做的拓展读不到另存的那份 JSON 和数据文件夹(还没有安装卡上的勾选),智库里的文件照常。
 * 宿主按插件 id 封住已知把令牌存进 JSON 的插件。读过哪些字段由宿主记下(第 2 期判「数据格式变了」)。
 */
import { AddonNotImplementedError, type AddonFacadeEnv, type AddonHookRecord, type AddonPresence } from './types'

export interface AddonDataMembers {
  /** 原插件放在智库里的文件:按 glob 列出库内相对路径(如 `'**\/*.deck.md'`)。内容用 `ctx.app.readFile` 读。 */
  files(glob: string): Promise<string[]>
  /** 原插件 `ctx.saveData` 存的那份 JSON(只读快照)。没存过 → null;读不出来 → reject(不是 null)。 */
  data: { read<T = unknown>(): Promise<T | null> }
  /** 原插件的数据文件夹(`ctx.storage`,在智库外面;只读)。 */
  storage: {
    readText(path: string): Promise<string>
    list(path?: string): Promise<Array<{ name: string; isDir: boolean }>>
  }
}

export function createDataMembers(_env: AddonFacadeEnv): AddonDataMembers {
  return {
    files: () => { throw new AddonNotImplementedError('files') },
    data: { read: () => { throw new AddonNotImplementedError('data.read') } },
    storage: {
      readText: () => { throw new AddonNotImplementedError('storage.readText') },
      list: () => { throw new AddonNotImplementedError('storage.list') },
    },
  }
}

/** 「数据还在不在」:换版前查不了(字段级的判断在第 2 期)。 */
export function checkDataTarget(_hook: AddonHookRecord): AddonPresence {
  return 'unknown'
}
