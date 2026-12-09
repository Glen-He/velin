import { Button } from '@velin/ui/Button.tsx'
import { SegmentedControl } from '@velin/ui/SegmentedControl.tsx'
import { truncateText } from '@velin/contracts/policy'
import type { SettingsViewProps } from './types'
import {
  SettingsPanel,
  SettingsGroup,
  SettingsRow,
  Toggle,
} from './SettingsPrimitives'

export function GeneralSettings({
  edgeRevealEnabled,
  onEdgeRevealEnabledChange,
}: Pick<SettingsViewProps, 'edgeRevealEnabled' | 'onEdgeRevealEnabledChange'>) {
  return (
    <SettingsPanel title="通用">
      <SettingsGroup title="侧边栏">
        <div className="panel-card">
          <SettingsRow
            title="边缘唤出侧边栏"
            description="侧边栏隐藏时，将指针移到窗口最左侧临时显示。"
          >
            <Toggle
              checked={edgeRevealEnabled}
              label="边缘唤出侧边栏"
              onChange={onEdgeRevealEnabledChange}
            />
          </SettingsRow>
        </div>
      </SettingsGroup>
    </SettingsPanel>
  )
}

const instructionPresets = [
  { label: '默认', value: '' },
  {
    label: '会议纪要',
    value:
      '优先按「结论摘要 → 关键讨论 → 行动项（负责人/截止时间）→ 待确认问题」结构输出，语言精炼、可直接转发。',
  },
  {
    label: '公文润色',
    value:
      '采用正式、克制、逻辑清晰的职场书面语，先给结论再展开要点，避免空泛修饰与口语化表达。',
  },
  {
    label: '技术评审',
    value:
      '直接指出边界条件、并发风险、数据一致性隐患和可落地的改进方案，必要时给出简洁代码示例。',
  },
] as const

export function ChatSettings({
  onSendOnEnterChange,
  sendOnEnter,
  systemInstruction,
  onSystemInstructionChange,
}: Pick<
  SettingsViewProps,
  | 'onSendOnEnterChange'
  | 'sendOnEnter'
  | 'systemInstruction'
  | 'onSystemInstructionChange'
>) {
  const isMac = window.velin.window.platform === 'darwin'
  return (
    <SettingsPanel title="对话">
      <SettingsGroup title="输入">
        <div className="panel-card">
          <SettingsRow
            title="Enter 发送消息"
            description={
              sendOnEnter
                ? 'Shift + Enter 换行。'
                : isMac
                  ? '使用 Command + Enter 发送。'
                  : '使用 Ctrl + Enter 发送。'
            }
          >
            <Toggle
              checked={sendOnEnter}
              label="Enter 发送消息"
              onChange={onSendOnEnterChange}
            />
          </SettingsRow>
        </div>
      </SettingsGroup>
      <SettingsGroup title="助手指令">
        <div className="panel-card settings-instruction-card">
          <SegmentedControl
            label="常用办公预设"
            options={instructionPresets.map((preset) => ({
              label: preset.label,
              value: preset.value,
            }))}
            value={
              instructionPresets.find(
                (preset) => preset.value === systemInstruction.trim(),
              )?.value ?? '__custom__'
            }
            onChange={(nextValue) => onSystemInstructionChange(nextValue)}
          />
          <textarea
            className="field-input field-textarea settings-instruction-input"
            aria-label="自定义助手指令"
            placeholder="例如：优先用要点列出结论与待办，涉及数据时保留单位和出处…"
            maxLength={1500}
            rows={4}
            value={systemInstruction}
            onChange={(event) =>
              onSystemInstructionChange(
                truncateText(
                  event.currentTarget.value.replaceAll('\u0000', ''),
                  1500,
                ),
              )
            }
          />
          <p className="settings-instruction-hint">
            随每轮对话生效，仅影响表达风格与办公输出结构，不改变权限与事实核查边界（
            {systemInstruction.length}/1500）。
          </p>
        </div>
      </SettingsGroup>
    </SettingsPanel>
  )
}

export function AboutSettings() {
  return (
    <SettingsPanel title="关于">
      <SettingsGroup title="版本信息">
        <div className="panel-card">
          <SettingsRow
            title="Velin"
            description={`版本 ${__VELIN_APP_VERSION__}`}
          >
            <Button
              variant="secondary"
              type="button"
              sizeLabel="检查更新"
              onClick={() => void window.velin.window.checkForUpdates()}
            >
              检查更新
            </Button>
          </SettingsRow>
        </div>
      </SettingsGroup>
    </SettingsPanel>
  )
}
