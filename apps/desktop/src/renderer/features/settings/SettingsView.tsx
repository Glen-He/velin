import type { ReactNode } from 'react'
import type { SettingsViewProps } from './types'
import { AccountSettings } from '../account/AccountSettings'
import { AppearanceSettings } from './AppearanceSettings'
import { MemorySettings } from './MemorySettings'
import {
  GeneralSettings,
  ChatSettings,
  AboutSettings,
} from './PreferenceSettings'

function SettingsView({
  isActive = true,
  activeSection,
  appearanceMode,
  authUser,
  edgeRevealEnabled,
  fontScale,
  sendOnEnter,
  systemInstruction,
  onAppearanceModeChange,
  onUploadAvatar,
  onChangeDisplayName,
  onEdgeRevealEnabledChange,
  onFontScaleChange,
  onOpenSecuritySettings,
  onSignIn,
  onSendOnEnterChange,
  onSystemInstructionChange,
  onSignOut,
}: Omit<SettingsViewProps, 'onBack' | 'onSectionChange'> & {
  isActive?: boolean
}) {
  let content: ReactNode

  if (activeSection === 'account') {
    content = (
      <AccountSettings
        key={authUser?.id ?? 'signed-out'}
        authUser={authUser}
        onUploadAvatar={onUploadAvatar}
        onChangeDisplayName={onChangeDisplayName}
        onOpenSecuritySettings={onOpenSecuritySettings}
        onSignIn={onSignIn}
        onSignOut={onSignOut}
      />
    )
  } else if (activeSection === 'appearance') {
    content = (
      <AppearanceSettings
        appearanceMode={appearanceMode}
        fontScale={fontScale}
        onAppearanceModeChange={onAppearanceModeChange}
        onFontScaleChange={onFontScaleChange}
      />
    )
  } else if (activeSection === 'chat') {
    content = (
      <ChatSettings
        sendOnEnter={sendOnEnter}
        systemInstruction={systemInstruction}
        onSendOnEnterChange={onSendOnEnterChange}
        onSystemInstructionChange={onSystemInstructionChange}
      />
    )
  } else if (activeSection === 'memory') {
    content = (
      <MemorySettings
        key={authUser?.id ?? 'anonymous'}
        accountId={authUser?.id ?? null}
        isActive={isActive}
      />
    )
  } else if (activeSection === 'about') {
    content = <AboutSettings />
  } else {
    content = (
      <GeneralSettings
        edgeRevealEnabled={edgeRevealEnabled}
        onEdgeRevealEnabledChange={onEdgeRevealEnabledChange}
      />
    )
  }

  return (
    <main className="settings-page">
      <section className="settings-content" key={activeSection}>
        {content}
      </section>
    </main>
  )
}

export default SettingsView
