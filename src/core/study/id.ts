/** 本地唯一 id 生成器（时间戳 base36 + 计数 + 随机串）。 */
let counter = 0;

export function createId(prefix = 'id'): string {
  counter = (counter + 1) % 46656;
  const time = Date.now().toString(36);
  const count = counter.toString(36).padStart(3, '0');
  const random = Math.random().toString(36).slice(2, 8).padEnd(6, '0');
  return `${prefix}-${time}${count}${random}`;
}
