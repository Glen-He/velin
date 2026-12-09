// Electron 44 在 `electron .` 启动时也返回 app.isPackaged=true；
// process.defaultApp 才是区分开发运行与打包安装的稳定信号。
export const isDevelopment = process.defaultApp === true
