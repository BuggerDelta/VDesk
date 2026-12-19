// 应用版本统一从 package.json 读取，避免版本号在多处常量里漂移。
import pkg from '../../package.json'

export const APP_VERSION: string = pkg.version
