/** 对话里画过的图(GET /agent/sessions/:id/pictures)。一次画图工具调用 = 一批。 */
export interface SessionPictureBatch {
  /** 稳定:就是那次工具调用的 id;找不到是哪次调用画的(老记录),用消息 id。 */
  id: string
  /** 那条回答的时间(毫秒)。 */
  createdAt: number
  /** 画的时候给的描述;不知道就是空串。 */
  prompt: string
  ratio?: string
  /** 只有那次点名了模型才有。 */
  model?: string
  /** 改的已有的图,不是从头画的。 */
  edited: boolean
  pictures: Array<{ id: string; name: string; mime: string; path?: string }>
}
