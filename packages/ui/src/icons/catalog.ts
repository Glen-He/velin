export type IconSource = {
  id: string
  name: string
  kind: 'library' | 'custom' | 'brand' | 'embedded'
  license: string
  packageName?: string
  adapter?: string
  generated?: boolean
}

export type IconDefinition = {
  name: string
  sourceId: string
  symbol: string
  purpose: string
  implementation?: string
  retired?: boolean
  replacement?: string
}

// 来源标识保持开放；接入其他库时新增来源及适配模块，不改变业务组件的图标接口。
export const iconSources: readonly IconSource[] = [
  {
    id: 'lucide',
    name: 'Lucide',
    kind: 'library',
    packageName: 'lucide-react',
    license: 'ISC',
    adapter: 'providers/lucide.ts',
    generated: true,
  },
  { id: 'velin', name: 'Velin 自绘', kind: 'custom', license: '跟随项目许可' },
  {
    id: 'google',
    name: 'Google 品牌',
    kind: 'brand',
    license: '保留品牌标记及原有配色',
  },
  {
    id: 'milkdown',
    name: 'Milkdown Crepe 内置',
    kind: 'embedded',
    packageName: '@milkdown/crepe',
    license: 'MIT',
  },
]

const lucideBindings: readonly (readonly [
  name: string,
  symbol: string,
  purpose: string,
])[] = [
  ['AddIcon', 'Plus', '添加内容、新建对话与附件入口'],
  ['ApplicationSidebarCollapseIcon', 'PanelLeftClose', '收起应用主侧栏'],
  ['ApplicationSidebarExpandIcon', 'PanelLeftOpen', '展开应用主侧栏'],
  ['AppearanceIcon', 'Palette', '外观设置'],
  ['BackIcon', 'ChevronLeft', '返回上一级或上一步'],
  ['ChatIcon', 'MessageCircle', '对话设置'],
  ['CheckIcon', 'Check', '选中、确认与复制完成状态'],
  ['CloseIcon', 'X', '关闭界面、取消编辑或移除附件'],
  ['ContinueIcon', 'ArrowRight', '继续操作或打开目标内容'],
  ['CopyIcon', 'Copy', '复制内容、代码与回复'],
  ['CreateDocumentIcon', 'FilePlus2', '新建页面与文档'],
  ['CreateTeamIcon', 'UsersRound', '新建团队空间'],
  ['CredentialIcon', 'KeyRound', '凭据与授权码'],
  ['DeleteIcon', 'Trash2', '删除内容、移入回收站或移除共享授权'],
  ['DeviceLaptopIcon', 'Laptop', '电脑登录设备'],
  ['DevicePhoneIcon', 'Smartphone', '手机登录设备'],
  ['DeviceTabletIcon', 'Tablet', '平板登录设备'],
  ['DeviceTerminalIcon', 'Terminal', '终端登录设备'],
  ['DisclosureDownIcon', 'ChevronDown', '展开下拉项或已展开的目录节点'],
  ['DisclosureRightIcon', 'ChevronRight', '展开目录节点、进入子项及路径分隔'],
  ['DisclosureUpIcon', 'ChevronUp', '收起下拉项'],
  ['DocumentIcon', 'FileText', '文档与文件附件'],
  ['EditIcon', 'Pencil', '编辑内容或重命名'],
  ['EmailIcon', 'Mail', '邮箱字段与邮件验证'],
  ['HidePasswordIcon', 'EyeOff', '隐藏已显示的密码'],
  ['HistoryIcon', 'History', '历史版本'],
  ['ImageAttachmentIcon', 'Image', '图片附件'],
  ['InformationIcon', 'Info', '关于信息'],
  ['KnowledgeIcon', 'BookOpen', '知识入口与资料空间'],
  ['LoadingIcon', 'LoaderCircle', '操作进行中的内联反馈'],
  ['LockIcon', 'LockKeyhole', '密码与账号保护'],
  ['MemoryIcon', 'Brain', '记忆与上下文'],
  ['MovePageIcon', 'FileInput', '在知识库内移动页面与子页面'],
  ['MoreActionsIcon', 'MoreHorizontal', '更多资料操作'],
  ['OrganizationIcon', 'Building2', '公司成员与权限组管理'],
  ['PasskeyIcon', 'Fingerprint', '通行密钥登录'],
  ['PermissionsIcon', 'Shield', '资料共享与权限'],
  ['PublishKnowledgeIcon', 'BookUp', '管理页面供 AI 引用的发布版本'],
  ['PinSidebarIcon', 'Pin', '固定临时预览的应用侧栏'],
  ['PreferencesIcon', 'SlidersHorizontal', '通用偏好设置'],
  ['RecentIcon', 'Clock3', '最近访问'],
  ['RecoveryCodeIcon', 'ScrollText', '双重认证恢复码'],
  ['RefreshIcon', 'RefreshCw', '刷新列表与重新生成回复'],
  ['ScrollToLatestIcon', 'ArrowDown', '滚动到最新回复'],
  ['SearchIcon', 'Search', '搜索与筛选入口'],
  ['SendIcon', 'ArrowUp', '发送消息'],
  ['SettingsIcon', 'Settings', '设置入口与空间设置'],
  ['ShowPasswordIcon', 'Eye', '显示密码'],
  ['SignInIcon', 'LogIn', '登录账号'],
  ['SignOutIcon', 'LogOut', '退出账号或设备'],
  ['StopGenerationIcon', 'Square', '停止生成回复'],
  ['UpdateAvatarIcon', 'Camera', '选择或修改头像'],
  ['UserIcon', 'UserRound', '账号设置与默认头像'],
  ['VerificationCodeIcon', 'Hash', '数字验证码'],
  ['VerificationTimerIcon', 'Timer', '验证器验证方式'],
  ['TextBlockIcon', 'ALargeSmall', '编辑器正文块'],
  ['Heading1Icon', 'Heading1', '编辑器一级标题块'],
  ['Heading2Icon', 'Heading2', '编辑器二级标题块'],
  ['Heading3Icon', 'Heading3', '编辑器三级标题块'],
  ['Heading4Icon', 'Heading4', '编辑器四级标题块'],
  ['Heading5Icon', 'Heading5', '编辑器五级标题块'],
  ['Heading6Icon', 'Heading6', '编辑器六级标题块'],
  ['BulletListIcon', 'List', '编辑器无序列表块'],
  ['OrderedListIcon', 'ListOrdered', '编辑器有序列表块'],
  ['TaskListIcon', 'ListTodo', '编辑器待办块'],
  ['QuoteBlockIcon', 'Quote', '编辑器引用块'],
  ['DividerIcon', 'Minus', '编辑器分割线块'],
  ['ImageBlockIcon', 'Image', '编辑器图片块'],
  ['VideoBlockIcon', 'Video', '编辑器视频块'],
  ['FileBlockIcon', 'Paperclip', '编辑器文件附件块'],
  ['ColumnsBlockIcon', 'Columns2', '编辑器分栏块'],
  ['MentionIcon', 'AtSign', '编辑器成员提及'],
  ['FormulaBlockIcon', 'Sigma', '编辑器公式块'],
  ['CodeBlockIcon', 'Code', '编辑器代码块'],
  ['TableBlockIcon', 'Table', '编辑器表格块'],
  ['CalloutBlockIcon', 'MessageSquareText', '编辑器高亮块'],
  ['PageBlockIcon', 'FileText', '编辑器子页面块'],
]

export const iconCatalog: readonly IconDefinition[] = [
  ...lucideBindings.map(([name, symbol, purpose]) => ({
    name,
    symbol,
    purpose,
    sourceId: 'lucide',
  })),
  {
    name: 'ResourceSidebarCollapseIcon',
    sourceId: 'velin',
    symbol: 'ResourceSidebarCollapseIcon',
    implementation: 'custom/resource-sidebar.ts',
    purpose: '收起资料目录，向左实心圆角三角',
  },
  {
    name: 'ResourceSidebarExpandIcon',
    sourceId: 'velin',
    symbol: 'ResourceSidebarExpandIcon',
    implementation: 'custom/resource-sidebar.ts',
    purpose: '展开资料目录，向右实心圆角三角',
  },
  {
    name: 'GoogleProviderIcon',
    sourceId: 'google',
    symbol: 'GoogleProviderIcon',
    implementation: 'brands/GoogleProviderIcon.tsx',
    purpose: 'Google 登录品牌标记，保留原配色',
  },
]

// 仅保留历史来源记录，不导出已停用组件，防止再次用于相同操作。
export const retiredIcons: readonly IconDefinition[] = [
  {
    name: 'FolderIcon',
    sourceId: 'lucide',
    symbol: 'Folder',
    purpose: '旧文件夹类型已迁移为普通页面',
    retired: true,
    replacement: 'DocumentIcon',
  },
  {
    name: 'CreateFolderIcon',
    sourceId: 'lucide',
    symbol: 'FolderPlus',
    purpose: '资料层级已统一为父子页面，不再提供文件夹',
    retired: true,
    replacement: 'CreateDocumentIcon',
  },
  {
    name: 'LegacySpaceSettingsIcon',
    sourceId: 'lucide',
    symbol: 'Settings2',
    purpose: '旧空间设置入口，统一使用齿轮设置图标',
    retired: true,
    replacement: 'SettingsIcon',
  },
  ...['LibraryBig', 'ListTree', 'ListStart', 'ListEnd'].map((symbol) => ({
    name: `Legacy${symbol}Icon`,
    sourceId: 'lucide',
    symbol,
    purpose: '旧资料目录切换方案',
    retired: true,
    replacement: 'ResourceSidebarExpandIcon / ResourceSidebarCollapseIcon',
  })),
  ...(
    [
      ['IconLetterT', 'TextBlockIcon'],
      ['IconH1', 'Heading1Icon'],
      ['IconH2', 'Heading2Icon'],
      ['IconH3', 'Heading3Icon'],
      ['IconH4', 'Heading4Icon'],
      ['IconH5', 'Heading5Icon'],
      ['IconH6', 'Heading6Icon'],
      ['IconList', 'BulletListIcon'],
      ['IconListNumbers', 'OrderedListIcon'],
      ['IconListCheck', 'TaskListIcon'],
      ['IconQuote', 'QuoteBlockIcon'],
      ['IconMinus', 'DividerIcon'],
      ['IconPhoto', 'ImageBlockIcon'],
      ['IconVideo', 'VideoBlockIcon'],
      ['IconPaperclip', 'FileBlockIcon'],
      ['IconColumns2', 'ColumnsBlockIcon'],
      ['IconAt', 'MentionIcon'],
      ['IconMathFunction', 'FormulaBlockIcon'],
      ['IconCode', 'CodeBlockIcon'],
      ['IconTable', 'TableBlockIcon'],
      ['IconMessage', 'CalloutBlockIcon'],
      ['IconFileText', 'PageBlockIcon'],
    ] as const
  ).map(([symbol, replacement]) => ({
    name: `LegacyTabler${symbol.replace(/^Icon/, '')}Icon`,
    sourceId: 'tabler',
    symbol,
    purpose: 'Tabler 编辑器块图标，统一切换为 Lucide',
    retired: true,
    replacement,
  })),
]

export const embeddedIconSets = [
  {
    sourceId: 'milkdown',
    name: 'Crepe 编辑器控件',
    owner: 'apps/desktop/src/renderer/features/knowledge/PageEditor.tsx',
    purpose:
      '块操作、选区工具栏、斜线菜单及表格控件由上游功能维护，不复制上游整套 SVG',
  },
] as const

// 图标渲染尺寸与分类线宽档位的事实来源：样式只能使用这里登记的尺寸，
// 按六类角色分档（11px tiny、12–13px micro、14px compact、15–17px standard、18–20px medium、24–32px display），
// 主发送/添加/回到底部等核心强调动作单独使用 emphasis 档。
export const iconSizes = [
  11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 22, 24, 26, 27, 28, 32,
] as const

export const iconStrokeTiers = [
  { maxSize: 11, token: 'var(--icon-stroke-tiny)' },
  { maxSize: 13, token: 'var(--icon-stroke-micro)' },
  { maxSize: 14, token: 'var(--icon-stroke-compact)' },
  { maxSize: 17, token: 'var(--icon-stroke)' },
  { maxSize: 22, token: 'var(--icon-stroke-medium)' },
  { maxSize: Number.POSITIVE_INFINITY, token: 'var(--icon-stroke-display)' },
] as const

export function iconStrokeToken(size: number) {
  return (
    iconStrokeTiers.find((tier) => size <= tier.maxSize)?.token ??
    'var(--icon-stroke)'
  )
}

// 密集图标在 16px 下的墨迹覆盖率明显高于同组符号（实测 ≥27%），使用更细一档避免内部线条粘连。
// className 是 Lucide 生成的类名后缀，与符号名不总是一一对应，因此显式登记。
export const denseIcons = [
  { symbol: 'FileText', className: 'file-text' },
  { symbol: 'Image', className: 'image' },
  { symbol: 'PanelLeftClose', className: 'panel-left-close' },
  { symbol: 'PanelLeftOpen', className: 'panel-left-open' },
  { symbol: 'Table', className: 'table' },
  { symbol: 'Building2', className: 'building-2' },
  { symbol: 'MessageSquareText', className: 'message-square-text' },
  { symbol: 'Brain', className: 'brain' },
  { symbol: 'ScrollText', className: 'scroll-text' },
  { symbol: 'BookUp', className: 'book-up' },
  { symbol: 'Quote', className: 'quote' },
] as const
