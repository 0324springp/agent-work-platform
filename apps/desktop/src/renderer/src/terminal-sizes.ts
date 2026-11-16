/** 记录每个会话终端当前尺寸，供重启会话时复用（独立模块以保证组件可 Fast Refresh） */
export const terminalSizes = new Map<string, { cols: number; rows: number }>()
