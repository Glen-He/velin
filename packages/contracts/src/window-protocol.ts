export const windowIpcChannels = {
  unsavedCloseRequested: 'velin:window:unsaved-close-requested',
  discardAndClose: 'velin:window:discard-and-close',
  cancelUnsavedClose: 'velin:window:cancel-unsaved-close',
  checkForUpdates: 'velin:window:check-for-updates',
  getFullScreenState: 'velin:window:get-full-screen-state',
  fullScreenChanged: 'velin:window:full-screen-changed',
} as const
