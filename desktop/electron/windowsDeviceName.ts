/** Windows 逐段识别设备名，带扩展名或扩展名前有空格也算。 */
export const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i
