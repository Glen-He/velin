import {
  organizationIpcChannels,
  organizationRequestSchema,
  organizationResultSchema,
} from '@velin/contracts/organization'
import type {
  EnterpriseSnapshot,
  EnterpriseGroupUpdate,
} from '@velin/contracts/knowledge'
import { applyOrganizationMutation } from '../../../src/renderer/features/knowledge/organization-state'
import { app, BrowserWindow, screen } from 'electron'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mainWindowOptions } from '../../../src/main/window-options'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  workspaceIpcChannels,
  workspaceRequestSchema,
  workspaceResultSchema,
} from '@velin/contracts/knowledge-workspace'
import type {
  WorkspaceBase,
  WorkspaceDocument,
  WorkspacePage,
  WorkspaceResult,
  WorkspacePublication,
} from '@velin/contracts/knowledge-workspace'
import { pageFromMarkdown } from '@velin/contracts/page-markdown'
import { pageContentKey, pagePlainText } from '@velin/contracts/page-content'
import {
  knowledgeAssetIpcChannels,
  knowledgeAssetReadRequestSchema,
  knowledgeAssetSaveRequestSchema,
  knowledgeAssetSource,
  knowledgeAssetUploadSchema,
} from '@velin/contracts/knowledge-asset'
import { UserFacingError } from '@velin/contracts/error-copy'
import { authIpcChannels } from '@velin/contracts/auth-protocol'
import { chatIpcChannels } from '@velin/contracts/chat-protocol'
import { windowIpcChannels } from '@velin/contracts/window-protocol'
import { handleIpc } from '../../../src/main/ipc-handler'
const directory = process.env.VELIN_TEST_DIRECTORY,
  evidence = process.env.VELIN_TEST_EVIDENCE
if (!directory || !evidence)
  throw new Error('An isolated test directory is required.')
const pointerDiagnosticPath = join(evidence, 'pointer-failure.json')
app.setPath('userData', join(directory, 'profile'))
if (process.env.VELIN_TEST_REDUCED_MOTION === '1')
  app.commandLine.appendSwitch('force-prefers-reduced-motion', 'reduce')
setTimeout(() => app.exit(2), 180_000).unref()
void app.whenReady().then(async () => {
  if (process.platform === 'darwin') app.setActivationPolicy('regular')
  let window: BrowserWindow | undefined
  try {
    await mkdir(evidence, { recursive: true })
    const base: WorkspaceBase = {
      id: crypto.randomUUID(),
      ownerUserId: 'native-fixture',
      scope: 'personal',
      name: '我的资料',
      role: 'manager',
      revision: '1',
      archived: false,
      companyReadable: false,
      documentCount: 0,
    }
    const team: WorkspaceBase = {
      ...base,
      id: crypto.randomUUID(),
      scope: 'organization',
      name: '研发团队',
    }
    const docs: WorkspaceDocument[] = [],
      notes = new Map<string, WorkspacePage>(),
      fixtureAssets = new Map<
        string,
        { bytes: Uint8Array; mimeType: string; name: string }
      >()
    const noteText = (id: string) => {
      const note = notes.get(id)
      return note ? pagePlainText(note.content) : ''
    }
    const publications = new Map<
      string,
      {
        currentVersionId: string | null
        versions: WorkspacePublication['versions']
        key: string
      }
    >()
    let failPublication = false
    const organizationGroupId = crypto.randomUUID(),
      companyLibraryId = crypto.randomUUID()
    let organization: EnterpriseSnapshot = {
      revision: '1',
      groups: [{ id: organizationGroupId, name: '研发部' }],
      members: [
        {
          userId: 'native-fixture',
          email: 'admin@example.test',
          name: '界面验证',
          role: 'admin',
          enabled: true,
          groupIds: [],
        },
        {
          userId: 'colleague',
          email: 'colleague@example.test',
          name: '测试同事',
          role: 'member',
          enabled: true,
          groupIds: [organizationGroupId],
        },
      ],
    }
    const organizationGrants = new Map<
      string,
      EnterpriseGroupUpdate['baseGrants']
    >()
    let organizationWriteGate: Promise<void> | null = null
    let failOrganizationWrite = false,
      failOrganizationReadOnce = false,
      failOrganizationReadAfterWrite = false,
      organizationDenied = false
    const deletedBatches = new Map<string, WorkspaceDocument[]>()
    let failSource = false
    let recentIds: string[] = []
    const visit = (id: string) => {
      recentIds = [id, ...recentIds.filter((value) => value !== id)]
    }
    let failSave = false,
      readOnly = false,
      saveCount = 0,
      lastAccessBase: string | null = null
    let saveGate: Promise<void> | null = null
    const readGates = new Map<string, Promise<void>>()
    const readCounts = new Map<string, number>()
    const failedReads = new Set<string>()
    let releaseStartup: (() => void) | undefined
    let startupGate: Promise<void> | null = new Promise((resolve) => {
      releaseStartup = resolve
    })
    let initialRequests = 0
    let backgroundGate: Promise<void> | null = null
    let backgroundWaiting = false
    window = new BrowserWindow({
      ...mainWindowOptions(join(directory, 'preload.cjs')),
      width: 1400,
      height: 900,
      show: false,
    })
    const contents = window.webContents,
      errors: string[] = []
    // 坐标注入回归需要持续产出布局和合成帧，不受其他应用遮挡测试窗口影响。
    // 系统鼠标模式仍要求前台焦点，用于单独验证原生窗口命中。
    contents.setBackgroundThrottling(false)
    let externalRequests = 0
    contents.on('console-message', (event) => {
      if (event.level === 'error') errors.push(event.message)
    })
    contents.session.webRequest.onBeforeRequest((details, callback) => {
      if (/^https?:/.test(details.url)) {
        externalRequests++
        callback({ cancel: true })
      } else callback({})
    })
    handleIpc(windowIpcChannels.getFullScreenState, () =>
      window!.isFullScreen(),
    )
    const fullScreenChanged = () =>
      contents.send(windowIpcChannels.fullScreenChanged, window!.isFullScreen())
    window.on('enter-full-screen', fullScreenChanged)
    window.on('leave-full-screen', fullScreenChanged)
    handleIpc(authIpcChannels.getState, () => ({
      user: {
        id: 'native-fixture',
        name: '界面验证',
        email: 'fixture@example.test',
        emailVerified: true,
        image: null,
        twoFactorEnabled: false,
      },
    }))
    handleIpc(chatIpcChannels.listConversations, () => ({
      conversations: [],
      nextCursor: null,
    }))
    handleIpc(chatIpcChannels.listPendingAttachments, () => [])
    handleIpc(organizationIpcChannels.execute, async (event, value) => {
      assert.equal(event.sender, contents)
      assert.equal(event.senderFrame, contents.mainFrame)
      const { accountId, command } = organizationRequestSchema.parse(value)
      assert.equal(accountId, 'native-fixture')
      if (organizationDenied) return { action: 'accessDenied' }
      if (command.action === 'readOrganization') {
        if (failOrganizationReadOnce) {
          failOrganizationReadOnce = false
          throw new UserFacingError('测试组织读取失败。')
        }
        return organizationResultSchema.parse({
          action: command.action,
          organization,
        })
      }
      if (command.action === 'readGroup')
        return organizationResultSchema.parse({
          action: command.action,
          group: {
            id: command.groupId,
            name: organization.groups.find(
              (group) => group.id === command.groupId,
            )!.name,
            revision: organization.revision,
            members: organization.members
              .map((member) => ({
                ...member,
                groupIds: undefined,
                role: undefined,
                assigned: member.groupIds.includes(command.groupId),
              }))
              .map(({ userId, name, email, enabled, assigned }) => ({
                userId,
                name,
                email,
                enabled,
                assigned,
              })),
            bases: [
              {
                id: companyLibraryId,
                name: '公司制度',
                archived: false,
                role:
                  organizationGrants
                    .get(command.groupId)
                    ?.find((grant) => grant.baseId === companyLibraryId)
                    ?.role ?? null,
              },
            ],
          },
        })
      if (organizationWriteGate) await organizationWriteGate
      if (failOrganizationWrite)
        throw new UserFacingError('测试成员保存失败，修改仍保留。')
      assert.equal(command.input.expectedRevision, organization.revision)
      organization = applyOrganizationMutation(organization, command)
      if (command.action === 'saveGroup')
        organizationGrants.set(command.groupId, command.input.baseGrants)
      if (command.action === 'deleteGroup')
        organizationGrants.delete(command.groupId)
      organization = {
        ...organization,
        revision: String(Number(organization.revision) + 1),
      }
      if (failOrganizationReadAfterWrite) {
        failOrganizationReadAfterWrite = false
        failOrganizationReadOnce = true
      }
      return organizationResultSchema.parse({
        action: command.action,
        ok: true,
      })
    })
    handleIpc(workspaceIpcChannels.execute, async (event, value) => {
      assert.equal(event.sender, contents)
      assert.equal(event.senderFrame, contents.mainFrame)
      const { accountId, command } = workspaceRequestSchema.parse(value)
      assert.equal(accountId, 'native-fixture')
      let result: WorkspaceResult
      switch (command.action) {
        case 'ensureHome':
          initialRequests++
          if (startupGate) await startupGate
          result = {
            action: command.action,
            base: { ...base, role: readOnly ? 'reader' : 'manager' },
          }
          break
        case 'listBases':
          if (backgroundGate) {
            backgroundWaiting = true
            await backgroundGate
          }
          result = {
            action: command.action,
            bases: [{ ...base, role: readOnly ? 'reader' : 'manager' }, team],
            canCreateOrganization: true,
            canManageOrganization: !organizationDenied,
          }
          break
        case 'listTree':
          result = {
            action: command.action,
            documents: docs.filter((d) => d.baseId === command.baseId),
          }
          break
        case 'listRecent':
          result = {
            action: command.action,
            documents: recentIds
              .map((id) => notes.get(id)!)
              .filter(Boolean)
              .map((n) => ({
                ...n.document,
                visitedAt: Date.now(),
              })),
          }
          break
        case 'saveNote': {
          if (failSave) throw new UserFacingError('测试保存失败，正文仍保留。')
          if (saveGate) await saveGate
          assert.equal(readOnly, false)
          saveCount++
          const existing = notes.get(command.documentId)
          assert.equal(
            command.expectedRevision,
            existing?.document.revision ?? '0',
          )
          const document: WorkspacePage['document'] = {
            id: command.documentId,
            baseId: command.baseId,
            parentId: command.parentId ?? null,
            title: command.title,
            kind: 'note',
            revision: String(Number(existing?.document.revision ?? '0') + 1),
            createdByName: '界面验证',
            updatedAt: Date.now(),
          }
          const index = docs.findIndex((d) => d.id === document.id)
          if (index < 0) docs.push(document)
          else docs[index] = document
          const note: WorkspacePage = {
            format: 'page',
            document,
            content: command.content,
          }
          notes.set(document.id, note)
          visit(document.id)
          result = { action: command.action, note }
          break
        }
        case 'readNote': {
          readCounts.set(
            command.documentId,
            (readCounts.get(command.documentId) ?? 0) + 1,
          )
          const gate = readGates.get(command.documentId)
          if (gate) await gate
          if (failedReads.has(command.documentId))
            throw new UserFacingError('测试打开失败，原内容仍保留。')
          if (!docs.some((row) => row.id === command.documentId))
            throw new UserFacingError('页面已移入回收站。')
          const note = notes.get(command.documentId)
          assert.ok(note)
          visit(note.document.id)
          result = { action: command.action, note }
          break
        }
        case 'renameEntry': {
          const document = docs.find((row) => row.id === command.documentId)
          assert.ok(document)
          assert.equal(document.revision, command.expectedRevision)
          document.title = command.title
          document.revision = String(Number(document.revision) + 1)
          result = { action: command.action, document }
          break
        }
        case 'readPublication':
        case 'publishPage':
        case 'setPublication': {
          const note = notes.get(command.documentId)
          assert.ok(note)
          assert.equal(note.document.baseId, team.id)
          const stored = publications.get(command.documentId) ?? {
            currentVersionId: null,
            versions: [],
            key: '',
          }
          if (command.action !== 'readPublication') {
            if (failPublication)
              throw new UserFacingError('测试发布失败，请重试。')
            assert.equal(command.expectedRevision, note.document.revision)
            const id =
              command.action === 'publishPage'
                ? crypto.randomUUID()
                : command.versionId
            if (command.action === 'publishPage') {
              stored.versions.unshift({
                id: id!,
                version: stored.versions.length + 1,
                name: note.document.title,
                createdAt: Date.now(),
              })
              stored.key = pageContentKey(note.content)
            }
            stored.currentVersionId = id
            note.document.revision = String(Number(note.document.revision) + 1)
            const entry = docs.find((row) => row.id === note.document.id)!
            entry.revision = note.document.revision
          }
          publications.set(command.documentId, stored)
          result = {
            action: command.action,
            publication: {
              document: note.document,
              archived: false,
              currentVersionId: stored.currentVersionId,
              versions: stored.versions,
              draftChanged:
                !stored.currentVersionId ||
                stored.key !== pageContentKey(note.content),
            },
          }
          break
        }
        case 'readSource': {
          if (failSource) throw new UserFacingError('测试来源读取失败。')
          const second = command.after !== null
          result = {
            action: 'readSource',
            source: {
              name: '公司制度.pdf',
              version: 1,
              extractionStatus: 'complete',
              chunkCount: 2,
              characterCount: 20,
              chunks: [
                {
                  position: second ? 1 : 0,
                  page: 1,
                  content: second ? '第二段原文内容' : '第一段原文内容',
                },
              ],
              next: second ? null : 0,
            },
          }
          break
        }
        case 'movePage': {
          const entry = docs.find((row) => row.id === command.documentId)!
          assert.equal(entry.revision, command.expectedRevision)
          entry.parentId = command.parentId
          entry.revision = String(Number(entry.revision) + 1)
          const stored = notes.get(entry.id)
          if (stored)
            notes.set(entry.id, {
              ...stored,
              document: { ...entry, kind: 'note' },
            })
          result = { action: 'movePage', document: { ...entry } }
          break
        }
        case 'listTrash':
          result = {
            action: command.action,
            entries: [...deletedBatches.entries()].map(([id, items]) => ({
              ...items.find((row) => row.id === id)!,
              deletedAt: Date.now(),
              deletedByName: '界面验证',
              pageCount: items.length,
              canPurge: true,
            })),
          }
          break
        case 'trashPage': {
          const ids = new Set([command.documentId])
          for (let level = 0; level < 32; level++)
            for (const row of docs)
              if (row.parentId && ids.has(row.parentId)) ids.add(row.id)
          const entries = docs
            .filter((row) => ids.has(row.id))
            .map((row) => ({
              ...row,
              revision: String(Number(row.revision) + 1),
            }))
          deletedBatches.set(command.documentId, entries)
          for (let index = docs.length - 1; index >= 0; index--)
            if (ids.has(docs[index]!.id)) docs.splice(index, 1)
          recentIds = recentIds.filter((id) => !ids.has(id))
          result = {
            action: command.action,
            baseId: command.baseId,
            documentIds: [...ids],
          }
          break
        }
        case 'restorePage': {
          const entries = deletedBatches.get(command.documentId)!
          for (const entry of entries) {
            const document = {
              ...entry,
              revision: String(Number(entry.revision) + 1),
            }
            docs.push(document)
            const stored = notes.get(entry.id)
            if (stored)
              notes.set(entry.id, {
                ...stored,
                document: { ...document, kind: 'note' },
              })
          }
          deletedBatches.delete(command.documentId)
          result = {
            action: command.action,
            baseId: command.baseId,
            documentIds: entries.map((row) => row.id),
          }
          break
        }
        case 'purgePage': {
          const entries = deletedBatches.get(command.documentId)!
          for (const entry of entries) notes.delete(entry.id)
          deletedBatches.delete(command.documentId)
          result = {
            action: command.action,
            baseId: command.baseId,
            documentIds: entries.map((row) => row.id),
          }
          break
        }
        case 'listPeople':
          result = {
            action: command.action,
            people: [{ userId: 'native-fixture', name: '界面验证' }],
          }
          break
        case 'readAccess':
          lastAccessBase = command.baseId
          result = {
            action: command.action,
            access: {
              base: command.baseId === team.id ? team : base,
              users: [],
              groups: [],
              directory: [],
              availableGroups: [],
              canShare: true,
            },
          }
          break
        default:
          throw new Error('Unexpected fixture command: ' + command.action)
      }
      return workspaceResultSchema.parse(result)
    })
    handleIpc(knowledgeAssetIpcChannels.upload, async (event, value) => {
      assert.equal(event.sender, contents)
      const input = knowledgeAssetUploadSchema.parse(value)
      assert.equal(input.accountId, 'native-fixture')
      if (!input.bytes) throw new UserFacingError('Fixture requires bytes.')
      const id = crypto.randomUUID()
      fixtureAssets.set(id, {
        bytes: input.bytes,
        mimeType:
          input.kind === 'image' ? 'image/png' : 'application/octet-stream',
        name: input.name,
      })
      return {
        id,
        kind: input.kind,
        name: input.name,
        mimeType:
          input.kind === 'image' ? 'image/png' : 'application/octet-stream',
        sizeBytes: input.bytes.byteLength,
        src: knowledgeAssetSource(id),
      }
    })
    handleIpc(knowledgeAssetIpcChannels.read, async (event, value) => {
      assert.equal(event.sender, contents)
      const input = knowledgeAssetReadRequestSchema.parse(value)
      assert.equal(input.accountId, 'native-fixture')
      const asset = fixtureAssets.get(input.assetId)
      if (!asset) throw new UserFacingError('Fixture asset not found.')
      return {
        bytes: asset.bytes,
        mimeType: asset.mimeType,
        sizeBytes: asset.bytes.byteLength,
      }
    })
    handleIpc(knowledgeAssetIpcChannels.save, async (event, value) => {
      assert.equal(event.sender, contents)
      knowledgeAssetSaveRequestSchema.parse(value)
      return false
    })
    await window.loadFile(join(directory, 'renderer/index.html'))
    window.show()
    app.focus({ steal: true })
    window.focus()
    contents.focus()
    async function evaluate<T = unknown>(code: string): Promise<T> {
      try {
        return await contents.executeJavaScript(code)
      } catch (error) {
        throw new Error('Native renderer evaluation failed: ' + code, {
          cause: error,
        })
      }
    }
    async function until(code: string | (() => boolean)) {
      for (let i = 0; i < 300; i++) {
        if (typeof code === 'string' ? await evaluate(code) : code()) return
        await delay(30)
      }
      throw new Error(
        'Native UI condition timed out: ' +
          code +
          '\n' +
          JSON.stringify(errors),
      )
    }
    async function saved(check: () => boolean) {
      await until(check)
      // 写入适配器已完成还不等于 Renderer 已消费回执；真实离开保护必须解除。
      await until(
        "(()=>{const event=new Event('beforeunload',{cancelable:true});window.dispatchEvent(event);return !event.defaultPrevented})()",
      )
    }
    async function click(selector: string) {
      await evaluate(
        `document.querySelector(${JSON.stringify(selector)}).click()`,
      )
    }
    async function pointClick(selector: string, clickCount = 1) {
      {
        app.focus({ steal: true })
        window!.moveTop()
        window!.focus()
        contents.focus()
        // 事件注入直接送入目标 WebContents；只有系统鼠标模式依赖 OS 焦点。
        // 否则前台应用不让出焦点时，每次点击都会无效等待两秒并耗尽整体验收时间。
        if (process.env.VELIN_TEST_NATIVE_POINTER === '1')
          for (
            let attempt = 0;
            attempt < 20 && !window!.isFocused();
            attempt++
          ) {
            app.focus({ steal: true })
            window!.focus()
            await delay(100)
          }
        await delay(150)
        // 注入事件直接发给目标 WebContents；系统鼠标模式另外要求真实窗口焦点。
        if (process.env.VELIN_TEST_NATIVE_POINTER === '1')
          assert.ok(
            window!.isFocused(),
            'The isolated verification window must have focus.',
          )
        await until(`window.innerWidth===${window!.getContentBounds().width}`)
        await evaluate(
          'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
        )
      }
      const point = await evaluate<{ x: number; y: number }>(
        `(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
      )
      if (process.env.VELIN_TEST_NATIVE_POINTER === '1') {
        const bounds = window!.getContentBounds()
        await evaluate(
          `(()=>{const target=document.querySelector(${JSON.stringify(selector)});window.__nativePointerHit=false;window.__nativePointerEvent=null;window.__nativePointerListener=event=>{window.__nativePointerHit=target.contains(event.target);window.__nativePointerEvent={x:event.clientX,y:event.clientY,tag:event.target.tagName,label:event.target.closest('button')?.getAttribute('aria-label')}};document.addEventListener('pointerdown',window.__nativePointerListener,{capture:true,once:true})})()`,
        )
        execFileSync(join(directory!, 'macos-pointer'), [
          String(bounds.x + point.x),
          String(bounds.y + point.y),
          String(clickCount),
        ])
        await delay(180)
        const hit = await evaluate<boolean>(
          "document.removeEventListener('pointerdown',window.__nativePointerListener,true);window.__nativePointerHit",
        )
        if (!hit)
          await writeFile(
            pointerDiagnosticPath,
            JSON.stringify({
              selector,
              point,
              bounds,
              cursor: screen.getCursorScreenPoint(),
              displays: screen.getAllDisplays().map((display) => ({
                bounds: display.bounds,
                workArea: display.workArea,
                scaleFactor: display.scaleFactor,
              })),
              event: await evaluate('window.__nativePointerEvent'),
              hitRegions: await evaluate(
                `(()=>{const target=document.querySelector(${JSON.stringify(selector)}),rect=target.getBoundingClientRect();return {target:target.outerHTML,stack:document.elementsFromPoint(rect.x+rect.width/2,rect.y+rect.height/2).map(el=>({className:el.className,region:getComputedStyle(el).webkitAppRegion})),drag:[...document.querySelectorAll('*')].filter(el=>getComputedStyle(el).webkitAppRegion==='drag'&&getComputedStyle(el).visibility==='visible').map(el=>({className:el.className,rect:el.getBoundingClientRect().toJSON()}))}})()`,
              ),
              viewport: await evaluate(
                '({width:innerWidth,height:innerHeight})',
              ),
            }),
          )
        assert.equal(
          hit,
          true,
          `Native pointer did not reach ${selector}; a native drag region or another window intercepted it.`,
        )
        return
      }
      contents.sendInputEvent({
        type: 'mouseMove',
        x: Math.round(point.x),
        y: Math.round(point.y),
      })
      contents.sendInputEvent({
        type: 'mouseDown',
        button: 'left',
        clickCount,
        x: Math.round(point.x),
        y: Math.round(point.y),
      })
      contents.sendInputEvent({
        type: 'mouseUp',
        button: 'left',
        clickCount,
        x: Math.round(point.x),
        y: Math.round(point.y),
      })
      await delay(180)
    }
    type ButtonSnapshot = {
      background: string
      color: string
      border: string
      radius: number
      width: number
      height: number
      x: number
      y: number
    }
    async function buttonSnapshot(selector: string) {
      return evaluate<ButtonSnapshot>(
        `(()=>{const element=document.querySelector(${JSON.stringify(selector)}),style=getComputedStyle(element),rect=element.getBoundingClientRect();return {background:style.backgroundColor,color:style.color,border:style.borderColor,radius:parseFloat(style.borderTopLeftRadius),width:rect.width,height:rect.height,x:rect.x,y:rect.y}})()`,
      )
    }
    async function hover(selector: string | null) {
      app.focus({ steal: true })
      window!.moveTop()
      window!.focus()
      contents.focus()
      if (process.env.VELIN_TEST_NATIVE_POINTER === '1')
        await until(() => window!.isFocused())
      const point = selector
        ? await evaluate<{ x: number; y: number }>(
            `(()=>{const rect=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:rect.x+rect.width/2,y:rect.y+rect.height/2}})()`,
          )
        : {
            x: window!.getContentBounds().width - 5,
            y: window!.getContentBounds().height - 5,
          }
      contents.sendInputEvent({
        type: 'mouseMove',
        x: Math.round(point.x),
        y: Math.round(point.y),
      })
      await delay(220)
    }
    function colorLuminance(color: string) {
      const values = color
        .match(/[\d.]+/g)
        ?.slice(0, 3)
        .map(Number)
      assert.equal(values?.length, 3)
      return values!.reduce((sum, value, index) => {
        const channel = value / 255
        return (
          sum +
          (channel <= 0.04045
            ? channel / 12.92
            : ((channel + 0.055) / 1.055) ** 2.4) *
            [0.2126, 0.7152, 0.0722][index]!
        )
      }, 0)
    }
    async function verifyPillHover(selector: string) {
      await hover(null)
      const before = await buttonSnapshot(selector)
      assert.ok(
        before.radius >= before.height / 2,
        'Standalone actions must use the shared capsule shape.',
      )
      await hover(selector)
      const after = await buttonSnapshot(selector)
      assert.notEqual(
        after.background,
        before.background,
        'Hover must change the fill.',
      )
      assert.equal(
        after.border,
        before.border,
        'Hover must preserve the original border.',
      )
      assert.deepEqual(
        [after.x, after.y, after.width, after.height],
        [before.x, before.y, before.width, before.height],
        'Hover must not change action geometry.',
      )
      const [low, high] = [
        colorLuminance(after.color),
        colorLuminance(after.background),
      ].sort((left, right) => left - right)
      assert.ok(
        (high! + 0.05) / (low! + 0.05) >= 4.5,
        'Hovered text must retain readable contrast.',
      )
      return { before, after }
    }
    async function rightClick(selector: string) {
      const point = await evaluate<{ x: number; y: number }>(
        `(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+Math.min(40,r.width/2),y:r.y+r.height/2}})()`,
      )
      contents.sendInputEvent({
        type: 'mouseMove',
        x: Math.round(point.x),
        y: Math.round(point.y),
      })
      contents.sendInputEvent({
        type: 'mouseDown',
        button: 'right',
        clickCount: 1,
        x: Math.round(point.x),
        y: Math.round(point.y),
      })
      contents.sendInputEvent({
        type: 'mouseUp',
        button: 'right',
        clickCount: 1,
        x: Math.round(point.x),
        y: Math.round(point.y),
      })
      await until("!!document.querySelector('.resource-context-menu')")
    }
    async function closeMenu() {
      contents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
      contents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
      await until("!document.querySelector('.resource-context-menu')")
    }
    async function recordToggle(selector: string, panelId: string) {
      await evaluate(`(()=>{
        const target=document.querySelector(${JSON.stringify(selector)}),path=document.querySelector('.resource-location-bar > nav');
        window.__motionFrames=[];window.__motionDone=false;
        target.addEventListener('pointerdown',()=>{
          const start=performance.now();
          function frame(){
            const panel=document.getElementById(${JSON.stringify(panelId)}),style=getComputedStyle(path);
            window.__motionFrames.push({time:performance.now()-start,width:panel.getBoundingClientRect().width,contentWidth:document.querySelector('.resource-navigation').getBoundingClientRect().width,x:path.getBoundingClientRect().x,visible:style.visibility==='visible'&&Number(style.opacity)===1,same:path===document.querySelector('.resource-location-bar > nav')});
            if(performance.now()-start<240)requestAnimationFrame(frame);else window.__motionDone=true;
          }
          frame();
        },{once:true});
      })()`)
      await pointClick(selector)
      await until('window.__motionDone===true')
      const frames = await evaluate<
        Array<{
          time: number
          width: number
          contentWidth: number
          x: number
          visible: boolean
          same: boolean
        }>
      >('window.__motionFrames')
      assert.ok(
        frames.every((frame) => frame.visible && frame.same),
        'The breadcrumb must remain visible and mounted throughout the transition.',
      )
      const first = frames[0]!,
        last = frames.at(-1)!
      assert.ok(
        frames.every(
          (frame) => Math.abs(frame.contentWidth - first.contentWidth) < 1,
        ),
        'The clipped directory must keep its content width throughout the transition.',
      )
      if (process.env.VELIN_TEST_REDUCED_MOTION !== '1') {
        assert.ok(
          frames.some(
            (frame) =>
              frame.width > Math.min(first.width, last.width) + 2 &&
              frame.width < Math.max(first.width, last.width) - 2,
          ),
          'The sidebar must have intermediate widths instead of a discrete jump.',
        )
        const direction = Math.sign(last.x - first.x)
        for (let index = 1; index < frames.length; index++)
          assert.ok(
            direction * (frames[index]!.x - frames[index - 1]!.x) >= -1,
            'The breadcrumb must translate continuously without reversing or flashing.',
          )
      }
      return frames
    }
    async function newDocument() {
      const previous = await evaluate<string | null>(
        "document.querySelector('.resource-document-panel.is-active')?.dataset.documentId ?? null",
      )
      await pointClick('.resource-navigation .resource-new > button')
      await pointClick('.resource-context-menu [role=menuitem]')
      await until(
        `document.querySelector('.resource-document-panel.is-active')?.dataset.documentId!==${JSON.stringify(previous)}&&!!document.querySelector('.resource-document-panel.is-active .ProseMirror[contenteditable=true]')`,
      )
    }
    async function openUtility(label: string) {
      await pointClick('[aria-label=知识库选项]')
      await until("!!document.querySelector('.resource-context-menu')")
      await evaluate(
        `([...document.querySelectorAll('.resource-context-menu [role=menuitem]')].find(button=>button.textContent===${JSON.stringify(label)})).setAttribute('data-native-utility','true')`,
      )
      await pointClick('[data-native-utility=true]')
    }
    async function verifyMenuPlacement(trigger: string) {
      await until(
        "getComputedStyle(document.querySelector('.resource-context-menu')).visibility==='visible'",
      )
      assert.equal(
        await evaluate(
          `(()=>{const t=document.querySelector(${JSON.stringify(trigger)}).getBoundingClientRect(),m=document.querySelector('.resource-context-menu').getBoundingClientRect();return (m.top>=t.bottom||m.bottom<=t.top)&&m.left>=0&&m.right<=innerWidth&&m.top>=0&&m.bottom<=innerHeight})()`,
        ),
        true,
        'Anchored menus must fit the viewport and remain outside the trigger.',
      )
      assert.equal(
        await evaluate(
          "document.activeElement?.getAttribute('role')==='menuitem'",
        ),
        true,
      )
    }
    await until('window.pageModelVerification!==undefined')
    const model = await evaluate<{ success: boolean }>(
      'window.pageModelVerification',
    )
    await writeFile(join(evidence, 'page-model.json'), JSON.stringify(model))
    assert.equal(
      model.success,
      true,
      'Structured pages must round trip through the real editor schema.',
    )
    const fixtureDocumentId = crypto.randomUUID()
    const uploadedAsset = await evaluate<{ id: string; src: string }>(
      `(async()=>{const file=new File([new Uint8Array([137,80,78,71,13,10,26,10])],'fixture.png',{type:'image/png'});return await window.velin.knowledge.uploadAsset(${JSON.stringify('native-fixture')},{baseId:${JSON.stringify(base.id)},documentId:${JSON.stringify(fixtureDocumentId)},kind:'image',file})})()`,
    )
    assert.match(uploadedAsset.src, /^\/api\/knowledge\/assets\//)
    const uploadedAssetData = await evaluate<{
      length: number
      mimeType: string
    }>(
      `(async()=>{const data=await window.velin.knowledge.readAsset('native-fixture',${JSON.stringify(uploadedAsset.id)});return {length:data.bytes.byteLength,mimeType:data.mimeType}})()`,
    )
    assert.equal(uploadedAssetData.length, 8)
    assert.equal(uploadedAssetData.mimeType, 'image/png')
    await until("!!document.querySelector('.knowledge-entry')")
    await until(() => initialRequests > 0)
    await pointClick('.knowledge-entry')
    assert.equal(
      await evaluate(
        "getComputedStyle(document.querySelector('.knowledge-content-surface')).visibility",
      ),
      'visible',
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.resource-overview h1').textContent",
      ),
      '最近访问',
    )
    assert.equal(
      await evaluate(
        "document.querySelectorAll('.resource-placeholder-row').length",
      ),
      3,
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.resource-main').textContent.includes('正在')",
      ),
      false,
    )
    assert.ok(releaseStartup)
    startupGate = null
    releaseStartup()
    await until("document.querySelectorAll('.resource-space-row').length===3")
    assert.equal(
      await evaluate(
        `(()=>{const row=document.querySelector('[data-resource-id="${base.id}"]'),toggle=row.querySelector('.resource-space-toggle'),chevron=row.querySelector('.resource-space-disclosure');return !!(toggle.compareDocumentPosition(chevron)&Node.DOCUMENT_POSITION_FOLLOWING)&&chevron.getAttribute('aria-expanded')!==null})()`,
      ),
      true,
      'The space disclosure must be its own control following the label text.',
    )
    assert.equal(
      await evaluate(
        `!!document.querySelector('[data-resource-id="${base.id}"] .resource-add-page')`,
      ),
      true,
      'A writable space must expose an inline add-page control.',
    )
    assert.equal(
      await evaluate(
        `getComputedStyle(document.querySelector('[data-resource-id="${base.id}"] .resource-add-page')).opacity`,
      ),
      '0',
      'The inline add-page control stays hidden until the row is hovered or focused.',
    )
    const spaceExpanded = await evaluate<string | null>(
      `document.querySelector('[data-resource-id="${base.id}"] > .resource-space-disclosure').getAttribute('aria-expanded')`,
    )
    await pointClick(
      `[data-resource-id="${base.id}"] > .resource-space-disclosure`,
    )
    await until(
      `document.querySelector('[data-resource-id="${base.id}"] > .resource-space-disclosure').getAttribute('aria-expanded')!==${JSON.stringify(spaceExpanded)}`,
    )
    await pointClick(
      `[data-resource-id="${base.id}"] > .resource-space-disclosure`,
    )
    await until(
      `document.querySelector('[data-resource-id="${base.id}"] > .resource-space-disclosure').getAttribute('aria-expanded')===${JSON.stringify(spaceExpanded)}`,
    )
    // 整行都可折叠：点空白处等同点名称，不进入空间首页。
    await pointClick(`[data-resource-id="${base.id}"]`)
    await until(
      `document.querySelector('[data-resource-id="${base.id}"] > .resource-space-disclosure').getAttribute('aria-expanded')!==${JSON.stringify(spaceExpanded)}`,
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.resource-overview h1').textContent",
      ),
      '最近访问',
      'Toggling a space must not navigate away from the recent overview.',
    )
    await pointClick(`[data-resource-id="${base.id}"]`)
    await until(
      `document.querySelector('[data-resource-id="${base.id}"] > .resource-space-disclosure').getAttribute('aria-expanded')===${JSON.stringify(spaceExpanded)}`,
    )
    assert.equal(
      await evaluate(
        "[...document.querySelectorAll('.sidebar-toggle')].every(button=>button.textContent.trim()==='')",
      ),
      true,
    )
    await pointClick('.resource-navigation .resource-new > button')
    await verifyMenuPlacement('.resource-navigation .resource-new > button')
    await evaluate(
      "[...document.querySelectorAll('.resource-context-menu [role=menuitem]')].find(button=>button.textContent==='新建团队空间').setAttribute('data-native-create-team','true')",
    )
    await pointClick('[data-native-create-team=true]')
    await until("!!document.querySelector('dialog[aria-label=新建空间]')")
    for (const label of ['个人资料', '团队空间']) {
      await pointClick('dialog[aria-label=新建空间] [aria-label=空间归属]')
      await until("!!document.querySelector('[role=listbox]')")
      await writeFile(
        join(evidence, 'space-select-open.png'),
        await contents.capturePage().then((image) => image.toPNG()),
      )
      assert.equal(
        await evaluate(
          "getComputedStyle(document.querySelector('.knowledge-content-surface')).visibility==='visible'&&getComputedStyle(document.querySelector('.resource-main')).visibility==='visible'&&!!document.querySelector('.resource-space-row')",
        ),
        true,
        'Opening a select must preserve the background workspace.',
      )
      await evaluate(
        `([...document.querySelectorAll('[role=option]')].find(option=>option.textContent===${JSON.stringify(label)})).setAttribute('data-native-scope','true')`,
      )
      await pointClick('[data-native-scope=true]')
      await until("!document.querySelector('[role=listbox]')")
      assert.equal(
        await evaluate(
          "getComputedStyle(document.querySelector('.knowledge-content-surface')).visibility==='visible'",
        ),
        true,
      )
    }
    await writeFile(
      join(evidence, 'space-dialog.png'),
      await contents.capturePage().then((image) => image.toPNG()),
    )
    await pointClick(
      'dialog[aria-label=新建空间] .dialog-heading [aria-label=关闭]',
    )
    await until("!document.querySelector('dialog[aria-label=新建空间]')")
    assert.equal(
      await evaluate(
        "document.activeElement===document.querySelector('.resource-navigation .resource-new > button')",
      ),
      true,
    )
    await contents.executeJavaScript('document.fonts.ready.then(()=>true)')
    await writeFile(
      join(evidence, 'overview.png'),
      await contents.capturePage().then((image) => image.toPNG()),
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.resource-location-bar').getBoundingClientRect().top",
      ),
      0,
    )
    assert.equal(
      await evaluate(
        "getComputedStyle(document.querySelector('.knowledge-layout > .sidebar-resize-handle'),'::after').backgroundColor===getComputedStyle(document.querySelector('.sidebar-resize-handle'),'::after').backgroundColor",
      ),
      true,
    )
    assert.equal(
      await evaluate(
        "[...document.querySelectorAll('button')].some(button=>button.getAttribute('aria-label')?.includes('刷新'))",
      ),
      false,
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.resource-location-bar').getBoundingClientRect().height",
      ),
      44,
    )
    assert.equal(
      await evaluate(
        "(()=>{const a=document.querySelector('.window-titlebar .sidebar-toggle').getBoundingClientRect(),b=document.querySelector('button[aria-controls=knowledge-resource-navigation]').getBoundingClientRect();return a.y+a.height/2===b.y+b.height/2&&a.height===b.height})()",
      ),
      true,
    )
    const resourceToggleX = await evaluate<number>(
      "document.querySelector('button[aria-controls=knowledge-resource-navigation]').getBoundingClientRect().x",
    )
    await pointClick('button[aria-controls=knowledge-resource-navigation]')
    assert.equal(
      await evaluate(
        "document.querySelector('#knowledge-resource-navigation').getAttribute('aria-hidden')==='true'",
      ),
      true,
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.app-shell').classList.contains('is-sidebar-collapsed')",
      ),
      false,
    )
    assert.equal(
      await evaluate(
        "document.querySelector('button[aria-controls=knowledge-resource-navigation]').getBoundingClientRect().x",
      ),
      resourceToggleX,
    )
    await pointClick('button[aria-controls=sidebar-panel]')
    assert.equal(
      await evaluate(
        "document.querySelector('#knowledge-resource-navigation').getAttribute('aria-hidden')==='true'",
      ),
      true,
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.app-shell').classList.contains('is-sidebar-collapsed')",
      ),
      true,
    )
    await pointClick('button[aria-controls=knowledge-resource-navigation]')
    assert.equal(
      await evaluate(
        "document.querySelector('#knowledge-resource-navigation').getAttribute('aria-hidden')==='true'",
      ),
      false,
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.app-shell').classList.contains('is-sidebar-collapsed')",
      ),
      true,
    )
    assert.equal(
      await evaluate(
        "document.querySelector('button[aria-controls=sidebar-panel]').getBoundingClientRect().right < document.querySelector('button[aria-controls=knowledge-resource-navigation]').getBoundingClientRect().left",
      ),
      true,
    )
    await writeFile(
      join(evidence, 'application-collapsed.png'),
      await contents.capturePage().then((image) => image.toPNG()),
    )
    await pointClick('button[aria-controls=sidebar-panel]')
    assert.equal(
      await evaluate(
        "document.querySelector('#knowledge-resource-navigation').getAttribute('aria-hidden')==='true'",
      ),
      false,
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.app-shell').classList.contains('is-sidebar-collapsed')",
      ),
      false,
    )
    assert.equal(
      await evaluate(
        "document.querySelectorAll('button[aria-controls=knowledge-resource-navigation]').length",
      ),
      1,
    )
    app.focus({ steal: true })
    window.focus()
    contents.focus()
    await delay(100)
    await evaluate(
      "document.querySelector('button[aria-controls=knowledge-resource-navigation]').focus()",
    )
    for (const expected of [true, false]) {
      contents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
      contents.sendInputEvent({ type: 'char', keyCode: '\r' })
      contents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
      await delay(80)
      assert.equal(
        await evaluate(
          "document.querySelector('#knowledge-resource-navigation').getAttribute('aria-hidden')==='true'",
        ),
        expected,
        'Keyboard activation must affect only the resource navigator.',
      )
      assert.equal(
        await evaluate("document.activeElement.getAttribute('aria-controls')"),
        'knowledge-resource-navigation',
      )
    }
    // 资料页只由按钮切换，不因经过窗口边缘而自行展开。
    await pointClick('button[aria-controls=sidebar-panel]')
    await pointClick('button[aria-controls=knowledge-resource-navigation]')
    contents.sendInputEvent({ type: 'mouseMove', x: 1, y: 160 })
    await delay(180)
    assert.equal(
      await evaluate(
        "document.querySelector('.app-shell').classList.contains('is-sidebar-collapsed')",
      ),
      true,
    )
    assert.equal(
      await evaluate(
        "document.querySelector('#knowledge-resource-navigation').getAttribute('aria-hidden')",
      ),
      'true',
    )
    await pointClick('button[aria-controls=sidebar-panel]')
    await pointClick('button[aria-controls=knowledge-resource-navigation]')
    const primaryWidth = await evaluate<number>(
      "document.querySelector('#sidebar-panel').getBoundingClientRect().width",
    )
    // 两条分隔条使用相同组件并真实拖动，宽度偏好相互独立。
    const resizePoint = await evaluate<{ x: number; y: number }>(
      "(()=>{const r=document.querySelector('.knowledge-layout > [role=separator]').getBoundingClientRect();return {x:r.x+r.width/2,y:220}})()",
    )
    contents.sendInputEvent({
      type: 'mouseMove',
      x: Math.round(resizePoint.x),
      y: resizePoint.y,
    })
    contents.sendInputEvent({
      type: 'mouseDown',
      button: 'left',
      clickCount: 1,
      x: Math.round(resizePoint.x),
      y: resizePoint.y,
    })
    for (let delta = 5; delta <= 40; delta += 5) {
      contents.sendInputEvent({
        type: 'mouseMove',
        modifiers: ['leftbuttondown'],
        x: Math.round(resizePoint.x) + delta,
        y: resizePoint.y,
      })
      await delay(20)
    }
    contents.sendInputEvent({
      type: 'mouseUp',
      button: 'left',
      clickCount: 1,
      x: Math.round(resizePoint.x) + 40,
      y: resizePoint.y,
    })
    await delay(100)
    assert.equal(
      await evaluate(
        "document.querySelector('#knowledge-resource-navigation').getBoundingClientRect().width",
      ),
      300,
    )
    assert.equal(
      await evaluate(
        "localStorage.getItem('velin:preference:knowledge-sidebar-width')",
      ),
      '300',
    )
    assert.equal(
      await evaluate(
        "document.querySelector('#sidebar-panel').getBoundingClientRect().width",
      ),
      primaryWidth,
    )
    await evaluate(
      "document.querySelector('.knowledge-layout > [role=separator]').focus()",
    )
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Right' })
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Right' })
    await delay(80)
    assert.equal(
      await evaluate(
        "document.querySelector('#knowledge-resource-navigation').getBoundingClientRect().width",
      ),
      310,
    )
    await pointClick('.knowledge-layout > [role=separator]', 2)
    assert.equal(
      await evaluate(
        "document.querySelector('#knowledge-resource-navigation').getBoundingClientRect().width",
      ),
      260,
    )
    await evaluate(
      "document.querySelector('.knowledge-layout > [role=separator]').focus()",
    )
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Home' })
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Home' })
    await delay(100)
    const minimumPoint = await evaluate<{ x: number; y: number }>(
      "(()=>{const r=document.querySelector('.knowledge-layout > [role=separator]').getBoundingClientRect();return {x:r.x+r.width/2,y:220}})()",
    )
    contents.sendInputEvent({
      type: 'mouseDown',
      button: 'left',
      clickCount: 1,
      x: Math.round(minimumPoint.x),
      y: minimumPoint.y,
    })
    contents.sendInputEvent({
      type: 'mouseMove',
      modifiers: ['leftbuttondown'],
      x: Math.round(minimumPoint.x) - 90,
      y: minimumPoint.y,
    })
    await delay(100)
    contents.sendInputEvent({
      type: 'mouseUp',
      button: 'left',
      clickCount: 1,
      x: Math.round(minimumPoint.x) - 90,
      y: minimumPoint.y,
    })
    await until(
      "document.querySelector('#knowledge-resource-navigation').getAttribute('aria-hidden')==='true'",
    )
    assert.equal(
      await evaluate(
        "localStorage.getItem('velin:preference:knowledge-sidebar-width')",
      ),
      '260',
    )
    await pointClick('button[aria-controls=knowledge-resource-navigation]')
    assert.equal(
      await evaluate(
        "document.querySelector('#knowledge-resource-navigation').getBoundingClientRect().width",
      ),
      260,
    )
    await pointClick('.knowledge-layout > [role=separator]', 2)
    for (const selector of [
      '.resource-space-row',
      '.resource-recent',
      '.resource-navigation .resource-new > button',
    ]) {
      await rightClick(selector)
      assert.ok(
        await evaluate(
          "document.querySelectorAll('.resource-context-menu [role=menuitem]').length>0",
        ),
      )
      await closeMenu()
    }
    await rightClick(`[data-resource-id="${base.id}"]`)
    await evaluate(
      "[...document.querySelectorAll('.resource-context-menu button')].find(button=>button.textContent==='打开空间').click()",
    )
    await until("!!document.querySelector('.resource-overview-heading')")
    const toolbarButton = '.resource-overview-heading .pill-button'
    const toolbarFeedback = await verifyPillHover(toolbarButton)
    assert.equal(toolbarFeedback.before.height, 32)
    await evaluate(
      `document.querySelector(${JSON.stringify(toolbarButton)}).focus()`,
    )
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
    contents.sendInputEvent({ type: 'char', keyCode: '\r' })
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
    await until(
      "document.querySelector('.resource-overview-heading .resource-new > button').getAttribute('aria-expanded')==='true'",
    )
    await verifyMenuPlacement(toolbarButton)
    const disabledItem = '.resource-context-menu [role=menuitem]'
    await evaluate(
      `document.querySelector(${JSON.stringify(disabledItem)}).disabled=true`,
    )
    await hover(null)
    const disabledMenuBefore = await buttonSnapshot(disabledItem)
    await hover(disabledItem)
    assert.deepEqual(
      await buttonSnapshot(disabledItem),
      disabledMenuBefore,
      'Disabled menu items must not respond to hover.',
    )
    await evaluate(
      `document.querySelector(${JSON.stringify(disabledItem)}).disabled=false`,
    )
    await evaluate(
      "document.querySelector('.resource-context-menu [role=menuitem]').focus()",
    )
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
    await until(
      "document.querySelector('.resource-overview-heading .resource-new > button').getAttribute('aria-expanded')==='false'",
    )
    await evaluate(
      `document.querySelector(${JSON.stringify(toolbarButton)}).style.cssText='position:fixed;right:12px;bottom:12px'`,
    )
    await pointClick(toolbarButton)
    await verifyMenuPlacement(toolbarButton)
    assert.equal(
      await evaluate(
        "document.querySelector('.resource-context-menu').getBoundingClientRect().bottom<document.querySelector('.resource-overview-heading .pill-button').getBoundingClientRect().top",
      ),
      true,
    )
    await closeMenu()
    await evaluate(
      `document.querySelector(${JSON.stringify(toolbarButton)}).style.cssText=''`,
    )
    await newDocument()
    const parentPageId = docs[0]!.id
    await evaluate(
      "document.querySelector('.resource-document-panel.is-active [aria-label=文档标题]').focus();document.execCommand('selectAll')",
    )
    await contents.insertText('项目资料')
    await saved(() => notes.get(parentPageId)?.document.title === '项目资料')
    await evaluate(
      "document.querySelector('.resource-document-panel.is-active .ProseMirror').focus()",
    )
    await contents.insertText('父页面保留自己的正文。')
    await saved(() => noteText(parentPageId).includes('父页面保留自己的正文。'))
    const pagesBeforeSlash = docs.length
    await evaluate(
      "document.querySelector('.resource-document-panel.is-active .ProseMirror').focus()",
    )
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
    contents.sendInputEvent({ type: 'char', keyCode: '\r' })
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
    await contents.insertText('/')
    await until(
      "[...document.querySelectorAll('.milkdown-slash-menu[data-show=true] li')].some(item=>item.textContent==='子页面')",
    )
    await evaluate(
      "[...document.querySelectorAll('.milkdown-slash-menu[data-show=true] li')].find(item=>item.textContent==='子页面').dispatchEvent(new PointerEvent('pointerup',{bubbles:true}))",
    )
    await until(() => docs.length === pagesBeforeSlash + 1)
    await until(
      "!!document.querySelector('.resource-document-panel.is-active .ProseMirror[contenteditable=true]')",
    )
    const noteId = docs.find(
      (document) => document.parentId === parentPageId,
    )!.id
    assert.equal(notes.get(noteId)?.document.parentId, parentPageId)
    await until(
      `document.querySelector('.resource-document-panel.is-active')?.dataset.documentId===${JSON.stringify(noteId)}`,
    )
    assert.equal(
      await evaluate(
        "[...document.querySelectorAll('.resource-document-panel.is-active button')].some(button=>button.textContent==='新建子页面')",
      ),
      false,
    )
    assert.ok(noteText(parentPageId).includes('父页面保留自己的正文。'))
    await pointClick(
      `[data-resource-id="${parentPageId}"] > .resource-tree-link`,
    )
    await until(
      `document.querySelector('.resource-document-panel.is-active')?.dataset.documentId===${JSON.stringify(parentPageId)}`,
    )
    assert.ok(
      await evaluate(
        "document.querySelector('.resource-document-panel.is-active .ProseMirror').textContent.includes('父页面保留自己的正文。')",
      ),
    )
    assert.equal(
      await evaluate(
        "document.querySelectorAll('.resource-document-panel.is-active .resource-child-link').length",
      ),
      1,
    )
    await writeFile(
      join(evidence, 'parent-page.png'),
      await contents.capturePage().then((image) => image.toPNG()),
    )
    await pointClick('.resource-document-panel.is-active .resource-child-link')
    await until(
      `document.querySelector('.resource-document-panel.is-active')?.dataset.documentId===${JSON.stringify(noteId)}`,
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.resource-location-bar nav').textContent.includes('项目资料')",
      ),
      true,
    )
    // 空段落只显示添加按钮，并能打开编辑器自身的内容菜单。
    const emptyBlock = await evaluate<{ x: number; y: number }>(
      "(()=>{const r=document.querySelector('.resource-document-panel.is-active .ProseMirror > p').getBoundingClientRect();return {x:r.x+12,y:r.y+12}})()",
    )
    contents.sendInputEvent({
      type: 'mouseMove',
      x: Math.round(emptyBlock.x),
      y: Math.round(emptyBlock.y),
    })
    await until(
      "!!document.querySelector('.milkdown-block-handle[data-show=true][data-action=add]')",
    )
    assert.equal(
      await evaluate(
        "[...document.querySelector('.milkdown-block-handle[data-show=true]').children].filter(el=>getComputedStyle(el).display!=='none').length",
      ),
      1,
    )
    await pointClick('.milkdown-block-handle[data-show=true] > :first-child')
    await until(
      "[...document.querySelectorAll('.milkdown-slash-menu')].some(el=>el.dataset.show==='true'&&el.textContent.includes('一级标题'))",
    )
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
    await evaluate(
      "document.querySelector('[aria-label=文档标题]').focus();document.execCommand('selectAll')",
    )
    await contents.insertText('研发说明')
    await evaluate(
      "document.querySelector('.resource-document-panel.is-active .ProseMirror').focus()",
    )
    await contents.insertText('项目计划')
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
    contents.sendInputEvent({ type: 'char', keyCode: '\r' })
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
    await contents.insertText('中文正文：统一目录与直接编辑。')
    await saved(() => !!noteText(noteId).includes('中文正文'))
    assert.match(noteText(noteId), /项目计划/)
    assert.match(noteText(noteId), /中文正文/)
    assert.equal(notes.get(noteId)!.document.title, '研发说明')
    const settledSaveCount = saveCount
    await delay(1800)
    assert.equal(
      saveCount,
      settledSaveCount,
      'Autosave must settle without re-saving unchanged normalization.',
    )
    await evaluate(
      "window.__beforeMoveEditor=document.querySelector('.resource-document-panel.is-active .ProseMirror');const root=window.__beforeMoveEditor;root.focus();const range=document.createRange();range.selectNodeContents(root.lastElementChild);range.collapse(false);getSelection().removeAllRanges();getSelection().addRange(range)",
    )
    await contents.insertText('移动前保留的正文。')
    async function moveTo(label: string) {
      await pointClick('button[aria-label=页面操作]')
      await verifyMenuPlacement('button[aria-label=页面操作]')
      await writeFile(
        join(evidence!, 'page-action-menu.png'),
        await contents.capturePage().then((image) => image.toPNG()),
      )
      await evaluate(
        "[...document.querySelectorAll('.resource-context-menu button')].find(item=>item.textContent==='移动页面').click()",
      )
      await until(
        "!!document.querySelector('dialog[open] .select-trigger[aria-label=目标父页面]:not(:disabled)')",
      )
      await pointClick('dialog[open] .select-trigger[aria-label=目标父页面]')
      await until("!!document.querySelector('[role=option]')")
      await evaluate(
        `[...document.querySelectorAll('[role=option]')].find(item=>item.textContent.trim()===${JSON.stringify(label)}).setAttribute('data-move-target','true')`,
      )
      await pointClick('[data-move-target=true]')
      await pointClick(
        'dialog[open] .knowledge-dialog-actions .pill-button:not([data-variant=outline])',
      )
      await until("!document.querySelector('dialog[open]')")
      assert.equal(
        await evaluate(
          "window.__beforeMoveEditor===document.querySelector('.resource-document-panel.is-active .ProseMirror')",
        ),
        true,
      )
    }
    await moveTo('知识库根目录')
    assert.equal(notes.get(noteId)!.document.parentId, null)
    assert.match(noteText(noteId), /移动前保留/)
    await moveTo('项目资料')
    assert.equal(notes.get(noteId)!.document.parentId, parentPageId)
    await evaluate(
      "(()=>{const root=document.querySelector('.resource-document-panel.is-active .ProseMirror'),paragraph=[...root.querySelectorAll('p')].find(item=>item.textContent.length>0),text=document.createTreeWalker(paragraph,NodeFilter.SHOW_TEXT).nextNode(),range=document.createRange();range.setStart(text,0);range.setEnd(text,Math.min(2,text.textContent.length));root.focus();const selection=getSelection();selection.removeAllRanges();selection.addRange(range);document.dispatchEvent(new Event('selectionchange'))})()",
    )
    await until(
      "!!document.querySelector('.milkdown-toolbar[data-show=true] button[aria-label=加粗]')",
    )
    await evaluate(
      "document.querySelector('.milkdown-toolbar[data-show=true] button[aria-label=加粗]').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true}))",
    )
    await until(
      "!!document.querySelector('.resource-document-panel.is-active .ProseMirror strong')",
    )
    assert.equal(
      await evaluate("!!document.querySelector('.milkdown-toolbar [title]')"),
      false,
    )
    await saved(
      () =>
        !!notes
          .get(noteId)
          ?.content.document.content?.some((node) =>
            JSON.stringify(node).includes('strong'),
          ),
    )
    await rightClick(
      '.resource-document-panel.is-active .ProseMirror p:has(strong)',
    )
    await until(
      "[...document.querySelectorAll('.resource-context-menu button')].some(button=>button.textContent==='复制块')",
    )
    const blocksBefore = await evaluate<number>(
      "document.querySelector('.resource-document-panel.is-active .ProseMirror').children.length",
    )
    await evaluate(
      "[...document.querySelectorAll('.resource-context-menu button')].find(button=>button.textContent==='复制块').click()",
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.resource-document-panel.is-active .ProseMirror').children.length",
      ),
      blocksBefore + 1,
    )
    await saved(() => true)
    notes.set(noteId, {
      ...notes.get(noteId)!,
      content: pageFromMarkdown(
        '## 项目计划\n\n中文正文：统一目录与直接编辑。\n\n- 整理项目资料\n- 记录团队知识\n\n| 事项 | 状态 |\n| --- | --- |\n| 文档编辑 | 进行中 |',
      ),
    })
    await click('.resource-recent')
    await until("!!document.querySelector('.resource-name')")
    assert.deepEqual(
      await evaluate(
        "[...document.querySelectorAll('.resource-table th')].map(th=>th.textContent)",
      ),
      ['名称', '创建者', '最近访问'],
    )
    await writeFile(
      join(evidence, 'recent.png'),
      await contents.capturePage().then((image) => image.toPNG()),
    )
    await click('.resource-name')
    await until(
      "!!document.querySelector('.resource-document-panel.is-active .knowledge-editor table')",
    )
    const parentId = parentPageId
    // 跨空间切换覆盖慢读取、失败、取消和乱序回执，旧正文只在新编辑器可用后替换。
    function fixtureDocument(
      baseId: string,
      parentId: string | null,
      title: string,
      kind: 'note',
    ) {
      const document: WorkspacePage['document'] = {
        id: crypto.randomUUID(),
        baseId,
        parentId,
        title,
        kind,
        revision: '1',
        createdByName: '界面验证',
        updatedAt: Date.now(),
      }
      docs.push(document)
      if (kind === 'note')
        notes.set(document.id, {
          format: 'page',
          document,
          content: pageFromMarkdown(`正文：${title}`),
        })
      return document
    }
    const teamParentPage = fixtureDocument(team.id, null, '团队目录', 'note')
    const teamDocument = fixtureDocument(
      team.id,
      teamParentPage.id,
      '团队规范',
      'note',
    )
    const otherDocument = fixtureDocument(base.id, null, '个人备忘', 'note')
    const treeLink = (id: string) =>
      `[data-resource-id="${id}"] > .resource-tree-link`
    const activeDocument = (id: string) =>
      `document.querySelector('.resource-document-panel.is-active')?.dataset.documentId===${JSON.stringify(id)}&&!!document.querySelector('.resource-document-panel.is-active .ProseMirror[contenteditable=true]')`
    await evaluate("window.dispatchEvent(new Event('focus'))")
    await until(
      `!!document.querySelector('[data-resource-id="${otherDocument.id}"]')`,
    )
    await pointClick(
      `[data-resource-id="${team.id}"] > .resource-space-disclosure`,
    )
    await until(
      `!!document.querySelector('[data-resource-id="${teamParentPage.id}"]')`,
    )
    await pointClick(
      `[data-resource-id="${teamParentPage.id}"] > .resource-link-disclosure`,
    )
    await until(
      `!!document.querySelector('[data-resource-id="${teamDocument.id}"]')`,
    )
    await pointClick(treeLink(teamDocument.id))
    await until(activeDocument(teamDocument.id))
    await evaluate(
      "window.__publicationEditor=document.querySelector('.resource-document-panel.is-active .ProseMirror')",
    )
    async function openPublication() {
      await pointClick('[aria-label=页面操作]')
      await evaluate(
        "[...document.querySelectorAll('.resource-context-menu button')].find(item=>item.textContent==='AI 引用版本').click()",
      )
      await until(
        '!!document.querySelector(\'dialog[open] [aria-label="选择 AI 引用内容"]\')',
      )
    }
    await openPublication()
    failPublication = true
    await evaluate(
      "document.querySelector('dialog[open] button[type=submit]').click()",
    )
    await until(
      "document.querySelector('dialog[open] [role=alert]')?.textContent.includes('测试发布失败')",
    )
    assert.equal(publications.get(teamDocument.id)!.versions.length, 0)
    failPublication = false
    await evaluate(
      "document.querySelector('dialog[open] button[type=submit]').click()",
    )
    await until("!document.querySelector('dialog[open]')")
    assert.equal(publications.get(teamDocument.id)!.versions.length, 1)
    assert.equal(
      await evaluate(
        "document.querySelector('.resource-document-panel.is-active .ProseMirror')===window.__publicationEditor",
      ),
      true,
    )
    await openPublication()
    assert.equal(
      await evaluate(
        "document.querySelector('dialog[open] button[type=submit]').disabled",
      ),
      true,
    )
    const publicationTheme = await evaluate<string | null>(
      "document.documentElement.getAttribute('data-theme')",
    )
    await evaluate("document.documentElement.dataset.theme='dark'")
    await delay(200)
    await writeFile(
      join(evidence, 'page-publication-dark.png'),
      await contents.capturePage().then((image) => image.toPNG()),
    )
    await evaluate("document.documentElement.dataset.theme='light'")
    window.setSize(900, 700)
    await delay(200)
    assert.equal(
      await evaluate(
        "(()=>{const card=document.querySelector('dialog[open] .card-dialog').getBoundingClientRect();return card.left>=0&&card.right<=innerWidth&&card.top>=0&&card.bottom<=innerHeight})()",
      ),
      true,
    )
    assert.equal(
      await evaluate("!!document.activeElement?.closest('dialog[open]')"),
      true,
    )
    await writeFile(
      join(evidence, 'page-publication-narrow.png'),
      await contents.capturePage().then((image) => image.toPNG()),
    )
    window.setSize(1400, 900)
    await delay(200)
    await evaluate(
      `document.documentElement.${publicationTheme ? `setAttribute('data-theme',${JSON.stringify(publicationTheme)})` : "removeAttribute('data-theme')"}`,
    )
    await delay(200)
    await writeFile(
      join(evidence, 'page-publication.png'),
      await contents.capturePage().then((image) => image.toPNG()),
    )
    await pointClick('dialog[open] button[role=combobox]')
    await until(
      "!!document.querySelector('[role=option][data-radix-collection-item]')",
    )
    await evaluate(
      "[...document.querySelectorAll('[role=option]')].find(item=>item.textContent==='撤回发布').setAttribute('data-publication-withdraw','true')",
    )
    await pointClick('[data-publication-withdraw=true]')
    await evaluate(
      "document.querySelector('dialog[open] button[type=submit]').click()",
    )
    await until("!document.querySelector('dialog[open]')")
    assert.equal(publications.get(teamDocument.id)!.currentVersionId, null)
    await pointClick(treeLink(noteId))
    await until(activeDocument(noteId))
    await evaluate(`(()=>{
      window.__originalEditor=document.querySelector('.resource-document-panel.is-active .ProseMirror');
      window.__switchFrames=[];window.__recordSwitch=true;
      function frame(){
        const panels=[...document.querySelectorAll('.resource-document-panel.is-active')].filter(el=>getComputedStyle(el).visibility==='visible');
        window.__switchFrames.push({panels:[...document.querySelectorAll('.resource-document-panel')].map(el=>({id:el.dataset.documentId,visibility:getComputedStyle(el).visibility,inert:el.inert})),ids:panels.map(el=>el.dataset.documentId),body:panels[0]?.querySelector('.ProseMirror')?.textContent,path:document.querySelector('.resource-location-bar nav').textContent,count:document.querySelectorAll('.resource-document-panel').length});
        if(window.__recordSwitch)requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    })()`)
    let releaseRead: (() => void) | undefined
    readGates.set(
      teamDocument.id,
      new Promise((resolve) => {
        releaseRead = resolve
      }),
    )
    await pointClick(treeLink(teamDocument.id))
    await until(() => (readCounts.get(teamDocument.id) ?? 0) > 0)
    await delay(250)
    assert.equal(
      await evaluate(
        `!!document.querySelector('[data-resource-id="${teamDocument.id}"] .resource-navigation-spinner')`,
      ),
      true,
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.resource-document-panel.is-active .ProseMirror')===window.__originalEditor",
      ),
      true,
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.resource-document-panel.is-active .ProseMirror').getAttribute('contenteditable')",
      ),
      'false',
    )
    assert.ok(releaseRead)
    readGates.delete(teamDocument.id)
    releaseRead()
    await until(activeDocument(teamDocument.id))
    await pointClick(treeLink(noteId))
    await until(activeDocument(noteId))
    assert.equal(
      await evaluate(
        `document.querySelector('[data-resource-id="${team.id}"] > .resource-space-disclosure').getAttribute('aria-expanded')`,
      ),
      'true',
    )
    assert.equal(
      await evaluate(
        `document.querySelector('[data-resource-id="${teamParentPage.id}"] > .resource-link-disclosure').getAttribute('aria-expanded')`,
      ),
      'true',
    )
    assert.equal(
      await evaluate(
        `!!document.querySelector('[data-resource-id="${teamDocument.id}"]')`,
      ),
      true,
    )
    const switchFrames = await evaluate<
      Array<{ ids: string[]; body: string; path: string; count: number }>
    >('window.__recordSwitch=false;window.__switchFrames')
    await writeFile(
      join(evidence, 'document-switch-frames.json'),
      JSON.stringify(switchFrames),
    )
    assert.ok(switchFrames.length > 5)
    assert.ok(
      switchFrames.every(
        (frame) => frame.ids.length === 1 && frame.body && frame.count <= 2,
      ),
      'Every painted frame must retain one complete document, with at most one preparing replacement.',
    )
    assert.ok(
      switchFrames.every((frame) =>
        frame.ids[0] === noteId
          ? frame.path.includes('研发说明')
          : frame.ids[0] === teamDocument.id &&
            frame.path.includes(teamDocument.title),
      ),
      'The breadcrumb and visible document must change together.',
    )
    // 同一文档不重建；点回当前文档使尚未完成的切换作废。
    const beforeRead = readCounts.get(noteId)
    await evaluate(
      "window.__originalEditor=document.querySelector('.resource-document-panel.is-active .ProseMirror')",
    )
    await pointClick(treeLink(noteId))
    assert.equal(readCounts.get(noteId), beforeRead)
    assert.equal(
      await evaluate(
        "document.querySelector('.resource-document-panel.is-active .ProseMirror')===window.__originalEditor",
      ),
      true,
    )
    readGates.set(
      teamDocument.id,
      new Promise((resolve) => {
        releaseRead = resolve
      }),
    )
    await pointClick(treeLink(teamDocument.id))
    await pointClick(treeLink(noteId))
    assert.ok(releaseRead)
    readGates.delete(teamDocument.id)
    releaseRead()
    await delay(120)
    assert.equal(await evaluate(activeDocument(noteId)), true)
    // 先点击的请求最后回来，也不能覆盖最后一次选择。
    readGates.set(
      teamDocument.id,
      new Promise((resolve) => {
        releaseRead = resolve
      }),
    )
    await pointClick(treeLink(teamDocument.id))
    await pointClick(treeLink(otherDocument.id))
    await until(activeDocument(otherDocument.id))
    assert.ok(releaseRead)
    readGates.delete(teamDocument.id)
    releaseRead()
    await delay(120)
    assert.equal(await evaluate(activeDocument(otherDocument.id)), true)
    failedReads.add(teamDocument.id)
    await evaluate(
      "window.__originalEditor=document.querySelector('.resource-document-panel.is-active .ProseMirror')",
    )
    await pointClick(treeLink(teamDocument.id))
    await until(
      "document.querySelector('.knowledge-feedback[role=alert]')?.textContent.includes('测试打开失败')",
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.resource-document-panel.is-active .ProseMirror')===window.__originalEditor",
      ),
      true,
    )
    assert.equal(await evaluate(activeDocument(otherDocument.id)), true)
    failedReads.delete(teamDocument.id)
    await pointClick('.knowledge-feedback[role=alert] button')
    await until(activeDocument(teamDocument.id))
    await pointClick(treeLink(noteId))
    await until(activeDocument(noteId))
    // 快速输入后撤销不留下虚假的未保存状态；Cmd+S 不等待上游 200ms 序列化通知。
    const beforeUndoSave = saveCount
    await evaluate(
      "document.querySelector('.resource-document-panel.is-active .ProseMirror').focus()",
    )
    await contents.insertText('随后立即撤销的文字')
    contents.sendInputEvent({
      type: 'keyDown',
      keyCode: 'z',
      modifiers: ['meta'],
    })
    contents.sendInputEvent({
      type: 'keyUp',
      keyCode: 'z',
      modifiers: ['meta'],
    })
    await until(
      "!document.querySelector('.resource-document-panel.is-active .ProseMirror').textContent.includes('随后立即撤销的文字')",
    )
    await saved(() => true)
    assert.equal(saveCount, beforeUndoSave)
    await pointClick(treeLink(otherDocument.id))
    await until(activeDocument(otherDocument.id))
    assert.equal(
      await evaluate("!!document.querySelector('dialog[open]')"),
      false,
      'A reverted edit must not leave a stale dirty guard.',
    )
    await pointClick(treeLink(noteId))
    await until(activeDocument(noteId))
    await evaluate(
      "document.querySelector('.resource-document-panel.is-active .ProseMirror').focus()",
    )
    await contents.insertText('立即保存的当前快照')
    contents.sendInputEvent({
      type: 'keyDown',
      keyCode: 's',
      modifiers: ['meta'],
    })
    contents.sendInputEvent({
      type: 'keyUp',
      keyCode: 's',
      modifiers: ['meta'],
    })
    await saved(() => !!noteText(noteId).includes('立即保存的当前快照'))
    // 放弃切换的确认不提前清空草稿：目标读取失败时仍能编辑、保存并触发离开保护。
    failSave = true
    failedReads.add(teamDocument.id)
    await evaluate(
      "document.querySelector('.resource-document-panel.is-active .ProseMirror').focus()",
    )
    await contents.insertText('切换失败仍保留的草稿')
    await pointClick(treeLink(teamDocument.id))
    await until("!!document.querySelector('dialog[open]')")
    await evaluate(
      "[...document.querySelectorAll('dialog[open] button')].find(button=>button.textContent==='放弃修改').click()",
    )
    await until(
      "document.querySelector('.knowledge-feedback[role=alert]')?.textContent.includes('测试打开失败')",
    )
    assert.equal(await evaluate(activeDocument(noteId)), true)
    assert.equal(
      await evaluate(
        "document.querySelector('.resource-document-panel.is-active .ProseMirror').textContent.includes('切换失败仍保留的草稿')",
      ),
      true,
    )
    assert.equal(
      await evaluate(
        "(()=>{const event=new Event('beforeunload',{cancelable:true});window.dispatchEvent(event);return event.defaultPrevented})()",
      ),
      true,
    )
    failedReads.delete(teamDocument.id)
    failSave = false
    await evaluate(
      "[...document.querySelectorAll('.knowledge-feedback[role=alert] button')].find(button=>button.textContent==='关闭').click()",
    )
    await evaluate(
      "document.querySelector('.resource-document-panel.is-active .ProseMirror').focus()",
    )
    contents.sendInputEvent({
      type: 'keyDown',
      keyCode: 's',
      modifiers: ['meta'],
    })
    contents.sendInputEvent({
      type: 'keyUp',
      keyCode: 's',
      modifiers: ['meta'],
    })
    await saved(() => !!noteText(noteId).includes('切换失败仍保留的草稿'))
    assert.equal(
      await evaluate(
        `(()=>{const a=document.querySelector('[data-resource-id="${parentId}"]'),b=document.querySelector('[data-resource-id="${noteId}"]');return b.getBoundingClientRect().top-a.getBoundingClientRect().bottom})()`,
      ),
      2,
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.resource-tree-row').getBoundingClientRect().height",
      ),
      34,
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.resource-navigation .new-conversation-button').getBoundingClientRect().height",
      ),
      34,
    )
    for (const id of [parentId, noteId, team.id]) {
      await rightClick(`[data-resource-id="${id}"]`)
      assert.ok(
        await evaluate(
          "document.querySelector('.resource-context-menu').textContent.includes('打开')",
        ),
      )
      await closeMenu()
    }
    await rightClick(`[data-resource-id="${team.id}"]`)
    await evaluate(
      "[...document.querySelectorAll('.resource-context-menu button')].find(button=>button.textContent==='共享与权限').click()",
    )
    await until("!!document.querySelector('dialog[open]')")
    assert.equal(lastAccessBase, team.id)
    await until(
      "[...document.querySelectorAll('dialog[open] button')].some(button=>button.textContent==='取消')",
    )
    await evaluate(
      "[...document.querySelectorAll('dialog[open] button')].find(button=>button.textContent==='取消').click()",
    )
    await until("!document.querySelector('dialog[open]')")
    await rightClick(`[data-resource-id="${parentId}"]`)
    await evaluate(
      "[...document.querySelectorAll('.resource-context-menu button')].find(button=>button.textContent==='重命名').click()",
    )
    await until("document.activeElement?.matches('dialog[open] input')")
    await evaluate('document.activeElement.select()')
    await contents.insertText('项目归档')
    await click('dialog[open] button[type=submit]')
    await until("!document.querySelector('dialog[open]')")
    assert.equal(docs.find((row) => row.id === parentId)?.title, '项目归档')
    await rightClick(`[data-resource-id="${noteId}"]`)
    await evaluate(
      "[...document.querySelectorAll('.resource-context-menu button')].find(button=>button.textContent==='重命名').click()",
    )
    assert.equal(
      await evaluate(
        "document.activeElement?.matches('.knowledge-note-title')",
      ),
      true,
    )
    assert.equal(
      await evaluate("!!document.querySelector('dialog[open]')"),
      false,
    )

    await evaluate(
      "document.querySelector('.knowledge-layout > [role=separator]').focus()",
    )
    for (let index = 0; index < 2; index++) {
      contents.sendInputEvent({
        type: 'keyDown',
        keyCode: 'Right',
        modifiers: ['shift'],
      })
      contents.sendInputEvent({
        type: 'keyUp',
        keyCode: 'Right',
        modifiers: ['shift'],
      })
      await delay(30)
    }
    assert.equal(
      await evaluate(
        "document.querySelector('#knowledge-resource-navigation').getBoundingClientRect().width",
      ),
      340,
    )
    const motion = []
    motion.push(
      await recordToggle(
        'button[aria-controls=knowledge-resource-navigation]',
        'knowledge-resource-navigation',
      ),
    )
    motion.push(
      await recordToggle(
        'button[aria-controls=knowledge-resource-navigation]',
        'knowledge-resource-navigation',
      ),
    )
    motion.push(
      await recordToggle(
        'button[aria-controls=sidebar-panel]',
        'sidebar-panel',
      ),
    )
    motion.push(
      await recordToggle(
        'button[aria-controls=knowledge-resource-navigation]',
        'knowledge-resource-navigation',
      ),
    )
    motion.push(
      await recordToggle(
        'button[aria-controls=knowledge-resource-navigation]',
        'knowledge-resource-navigation',
      ),
    )
    motion.push(
      await recordToggle(
        'button[aria-controls=sidebar-panel]',
        'sidebar-panel',
      ),
    )
    await writeFile(join(evidence, 'motion.json'), JSON.stringify(motion))
    if (process.env.VELIN_TEST_NATIVE_POINTER === '1') {
      for (const selector of [
        'button[aria-controls=knowledge-resource-navigation]',
        'button[aria-controls=sidebar-panel]',
      ]) {
        const point = await evaluate<{ x: number; y: number }>(
          `(()=>{const target=document.querySelector(${JSON.stringify(selector)}),box=target.getBoundingClientRect();window.__rapidHits=0;window.__rapidListener=()=>window.__rapidHits++;target.addEventListener('pointerdown',window.__rapidListener);return {x:box.x+box.width/2,y:box.y+box.height/2}})()`,
        )
        const bounds = window.getContentBounds()
        const args = [
          String(bounds.x + point.x),
          String(bounds.y + point.y),
          '1',
        ]
        execFileSync(join(directory, 'macos-pointer'), args)
        execFileSync(join(directory, 'macos-pointer'), args)
        await delay(200)
        assert.equal(
          await evaluate('window.__rapidHits'),
          2,
          'Both native clicks must reach the control during an interrupted transition.',
        )
        assert.equal(
          await evaluate(
            `document.querySelector(${JSON.stringify(selector)}).getAttribute('aria-expanded')`,
          ),
          'true',
        )
        await evaluate(
          `document.querySelector(${JSON.stringify(selector)}).removeEventListener('pointerdown',window.__rapidListener)`,
        )
      }
    }
    await pointClick('.knowledge-layout > [role=separator]', 2)
    await writeFile(
      join(evidence, 'editor.png'),
      await contents.capturePage().then((image) => image.toPNG()),
    )
    const previousTheme = await evaluate<string | null>(
      'document.documentElement.dataset.theme??null',
    )
    await evaluate("document.documentElement.dataset.theme='dark'")
    await rightClick(`[data-resource-id="${noteId}"]`)
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'End' })
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'End' })
    await delay(50)
    assert.equal(
      await evaluate(
        "document.activeElement===document.querySelector('.resource-context-menu button:last-child')",
      ),
      true,
    )
    await writeFile(
      join(evidence, 'dark-context.png'),
      await contents.capturePage().then((image) => image.toPNG()),
    )
    await closeMenu()
    await evaluate(
      previousTheme === null
        ? 'delete document.documentElement.dataset.theme'
        : `document.documentElement.dataset.theme=${JSON.stringify(previousTheme)}`,
    )
    // 经过真实编辑器块选区和 dragstart 事件，只替换图像并保留原正文。
    const blockPoint = await evaluate<{ x: number; y: number }>(
      "(()=>{const r=document.querySelector('.resource-document-panel.is-active .ProseMirror > p').getBoundingClientRect();return {x:r.x+12,y:r.y+12}})()",
    )
    contents.sendInputEvent({
      type: 'mouseMove',
      x: Math.round(blockPoint.x),
      y: Math.round(blockPoint.y),
    })
    await until(
      "!!document.querySelector('.milkdown-block-handle[data-show=true]')",
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.milkdown-block-handle[data-show=true]').dataset.action",
      ),
      'drag',
    )
    assert.equal(
      await evaluate(
        "[...document.querySelector('.milkdown-block-handle[data-show=true]').children].filter(el=>getComputedStyle(el).display!=='none').length",
      ),
      1,
    )
    const drag = await evaluate<{
      className: string
      width: number
      text: string
    }>(`(()=>{
      const handle=document.querySelector('.milkdown-block-handle[data-show=true]'),transfer=new DataTransfer();let chosen=null;
      transfer.setDragImage=element=>{chosen=element};
      handle.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));
      handle.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:transfer}));
      const result={className:chosen?.className??'',width:chosen?.getBoundingClientRect().width??0,text:chosen?.textContent??''};
      handle.dispatchEvent(new DragEvent('dragend',{bubbles:true,dataTransfer:transfer}));return result;
    })()`)
    assert.equal(drag.className, 'knowledge-block-drag-preview')
    assert.ok(drag.width > 0 && drag.width <= 320)
    assert.match(drag.text, /中文正文/)
    assert.equal(
      await evaluate("document.querySelector('.knowledge-block-drag-preview')"),
      null,
    )
    if (process.env.VELIN_TEST_REDUCED_MOTION === '1') {
      assert.equal(
        await evaluate(
          "matchMedia('(prefers-reduced-motion: reduce)').matches",
        ),
        true,
      )
      assert.equal(
        await evaluate(
          "getComputedStyle(document.querySelector('.milkdown-block-handle')).transitionDuration",
        ),
        '0s',
      )
    }
    await evaluate(
      "document.querySelector('.resource-document-panel.is-active .ProseMirror').focus()",
    )
    // 中文组合输入未完成时不提交临时正文。
    await evaluate(
      "document.querySelector('.resource-document-panel.is-active .ProseMirror').dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))",
    )
    const beforeComposition = saveCount
    await contents.insertText(' 组合输入')
    await delay(1800)
    assert.equal(saveCount, beforeComposition)
    await evaluate(
      "document.querySelector('.resource-document-panel.is-active .ProseMirror').dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))",
    )
    await saved(() => !!noteText(noteId).includes('组合输入'))
    // 保存失败不会清空编辑器；恢复后手动重试。
    failSave = true
    await contents.insertText(' 保留的修改')
    await until("!!document.querySelector('.knowledge-save-error')")
    assert.match(
      await evaluate<string>(
        "document.querySelector('.resource-document-panel.is-active .ProseMirror').textContent",
      ),
      /保留的修改/,
    )
    failSave = false
    let releaseSave: (() => void) | undefined
    saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve
    })
    await click('.knowledge-save-error button')
    await until(
      "document.querySelector('.knowledge-save-error button')?.disabled===true",
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.knowledge-save-error button').textContent",
      ),
      '重试中…',
    )
    assert.ok(releaseSave)
    releaseSave()
    saveGate = null
    await saved(() => !!noteText(noteId).includes('保留的修改'))
    const mediaPage = pageFromMarkdown(
      '# 研发计划\n\n保留的修改\n\n![不加载远程图片](https://invalid.example/pixel.png "默认提示")\n\n[无效链接](javascript:alert(1))',
    )
    notes.set(noteId, {
      ...notes.get(noteId)!,
      content: {
        ...mediaPage,
        document: {
          ...mediaPage.document,
          content: [
            ...(mediaPage.document.content ?? []),
            {
              type: 'video-block',
              attrs: {
                blockId: crypto.randomUUID(),
                src: uploadedAsset.src,
                caption: '视频附件',
              },
            },
            {
              type: 'file-block',
              attrs: {
                blockId: crypto.randomUUID(),
                src: uploadedAsset.src,
                name: '说明.pdf',
                mimeType: 'application/pdf',
                sizeBytes: 1024,
              },
            },
          ],
        },
      },
    })
    await click('.resource-recent')
    await until("!!document.querySelector('.resource-name')")
    await click('.resource-name')
    await until(
      "document.querySelector('.resource-document-panel.is-active .ProseMirror')?.textContent.includes('保留的修改')",
    )
    // 远程图片只显示本地占位图，不允许把外部地址写入图片元素。
    assert.equal(
      await evaluate(
        'document.querySelectorAll(\'.knowledge-editor img[src]:not([src^="data:"])\').length',
      ),
      0,
    )
    assert.equal(
      await evaluate(
        "document.querySelectorAll('.knowledge-editor a[href^=javascript]').length",
      ),
      0,
    )
    await until(
      '!!document.querySelector(\'.knowledge-video video[src^="blob:"]\')',
    )
    assert.equal(
      await evaluate("document.querySelectorAll('.knowledge-file').length"),
      1,
    )
    await evaluate("document.querySelector('.knowledge-file-action').click()")
    await delay(150)
    assert.equal(
      await evaluate(
        "document.querySelector('.knowledge-file-action').textContent",
      ),
      '保存',
    )
    // 斜线菜单由真实编辑器生成，验证中文选项与默认气泡策略。
    const beforeSlash = saveCount
    await evaluate(
      "document.querySelector('.resource-document-panel.is-active .ProseMirror').focus();document.execCommand('selectAll')",
    )
    await contents.insertText('/')
    await until(
      "[...document.querySelectorAll('.milkdown-slash-menu')].some(el=>el.dataset.show==='true'&&el.textContent.includes('一级标题'))",
    )
    const slashMenuText = await evaluate<string>(
      "[...document.querySelectorAll('.milkdown-slash-menu')].find(el=>el.dataset.show==='true')?.textContent??''",
    )
    for (const label of [
      '高亮块',
      '图片',
      '视频',
      '文件附件',
      '分栏',
      '公式',
      '提及成员',
    ])
      assert.ok(
        slashMenuText.includes(label),
        `The slash menu must expose ${label}.`,
      )
    assert.equal(
      await evaluate("document.querySelectorAll('[title],svg title').length"),
      0,
    )
    assert.equal(
      await evaluate(
        "(()=>{const menu=[...document.querySelectorAll('.milkdown-slash-menu')].find(el=>el.dataset.show==='true');const item=[...menu.querySelectorAll('li')].find(el=>el.textContent.includes('分栏'));if(!item)return false;item.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));item.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));return true})()",
      ),
      true,
    )
    await until(
      "!!document.querySelector('.knowledge-editor .knowledge-columns')",
    )
    await saved(() =>
      Boolean(
        notes
          .get(noteId)
          ?.content.document.content?.some((node) => node.type === 'columns'),
      ),
    )
    await evaluate(
      "document.querySelector('.resource-document-panel.is-active .ProseMirror').focus();document.execCommand('selectAll')",
    )
    await contents.insertText('/')
    await until(
      "[...document.querySelectorAll('.milkdown-slash-menu')].some(el=>el.dataset.show==='true'&&el.textContent.includes('提及成员'))",
    )
    assert.equal(
      await evaluate(
        "(()=>{const menu=[...document.querySelectorAll('.milkdown-slash-menu')].find(el=>el.dataset.show==='true');const item=[...menu.querySelectorAll('li')].find(el=>el.textContent.includes('提及成员'));if(!item)return false;item.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));item.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));return true})()",
      ),
      true,
    )
    await until(
      "[...document.querySelectorAll('.context-menu-item')].some(el=>el.textContent.includes('界面验证'))",
    )
    await evaluate(
      "[...document.querySelectorAll('.context-menu-item')].find(el=>el.textContent.includes('界面验证')).click()",
    )
    await until(
      "!!document.querySelector('.knowledge-editor .knowledge-mention')",
    )
    await saved(() =>
      Boolean(
        notes
          .get(noteId)
          ?.content.document.content?.some((node) =>
            JSON.stringify(node).includes('"mention"'),
          ),
      ),
    )
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
    await saved(() => saveCount > beforeSlash)
    await evaluate(
      "document.querySelector('.resource-document-panel.is-active .ProseMirror').focus();document.execCommand('selectAll')",
    )
    await contents.insertText('项目资料与权限验证：保存后仍可继续编辑。')
    await saved(() => !!noteText(noteId).includes('项目资料与权限验证'))
    // 将后端角色变为只读，刷新必须原位保留文档与编辑器，同时更新可编辑状态。
    readOnly = true
    await evaluate("window.dispatchEvent(new Event('focus'))")
    await until(
      "!!document.querySelector('.resource-document-panel.is-active .ProseMirror[contenteditable=false]')",
    )
    window.setSize(900, 700)
    await delay(150)
    await evaluate(
      "document.documentElement.style.setProperty('font-size','20px')",
    )
    assert.equal(
      await evaluate('document.documentElement.scrollWidth<=window.innerWidth'),
      true,
    )
    await writeFile(
      join(evidence, 'narrow.png'),
      await contents.capturePage().then((image) => image.toPNG()),
    )
    await evaluate("document.documentElement.style.removeProperty('font-size')")
    window.setSize(1400, 900)
    await delay(150)
    readOnly = false
    await evaluate("window.dispatchEvent(new Event('focus'))")
    await until("!!document.querySelector('[aria-label=共享与权限]')")
    // 原生窗口尺寸和标题栏命中区的提交晚于 DOM，等待缩放复位后的系统合成。
    if (process.env.VELIN_TEST_NATIVE_POINTER === '1') await delay(500)
    await pointClick('[aria-label=共享与权限]')
    await until("!!document.querySelector('dialog[open]')")
    assert.equal(
      await evaluate("document.activeElement?.closest('dialog[open]')!==null"),
      true,
    )
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
    await until("!document.querySelector('dialog[open]')")
    await pointClick('[aria-label=空间设置]')
    await until("!!document.querySelector('dialog[open]')")
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
    await until("!document.querySelector('dialog[open]')")
    assert.equal(
      await evaluate("!!document.querySelector('.knowledge-document-status')"),
      false,
    )
    // 先打开过资料页，再切聊天和设置，防止隐藏页面留下原生拖动区域。
    await pointClick('.sidebar-header .new-conversation-button')
    await until(
      "!document.querySelector('.app-shell').classList.contains('is-knowledge-view')",
    )
    for (const expected of [true, false]) {
      await pointClick('button[aria-controls=sidebar-panel]')
      assert.equal(
        await evaluate(
          "document.querySelector('.app-shell').classList.contains('is-sidebar-collapsed')",
        ),
        expected,
      )
    }
    await pointClick('.account-button')
    await until("!!document.querySelector('.account-menu')")
    await pointClick('.account-menu button')
    await until(
      "document.querySelector('.app-shell').classList.contains('is-settings-view')",
    )
    for (const expected of [true, false]) {
      await pointClick('button[aria-controls=sidebar-panel]')
      assert.equal(
        await evaluate(
          "document.querySelector('.app-shell').classList.contains('is-sidebar-collapsed')",
        ),
        expected,
      )
    }
    // 账号页使用实际共享视图，检查危险入口、普通入口和禁用态的真实悬停结果。
    await evaluate(
      "[...document.querySelectorAll('.settings-navigation-item')].find(button=>button.textContent.includes('账号')).click()",
    )
    await until(
      "!!document.querySelector('.settings-panel .pill-button[data-variant=danger]')",
    )
    const originalTheme = await evaluate<string | null>(
      "document.documentElement.getAttribute('data-theme')",
    )
    const buttonFeedback: Record<string, unknown> = { toolbar: toolbarFeedback }
    for (const theme of ['light', 'dark']) {
      await evaluate(
        `document.documentElement.dataset.theme=${JSON.stringify(theme)}`,
      )
      buttonFeedback[theme] = {
        secondary: await verifyPillHover(
          '.settings-panel .pill-button[data-variant=secondary]',
        ),
        danger: await verifyPillHover(
          '.settings-panel .pill-button[data-variant=danger]',
        ),
      }
      await writeFile(
        join(evidence, `account-hover-${theme}.png`),
        await contents.capturePage().then((image) => image.toPNG()),
      )
      const dangerButton = '.settings-panel .pill-button[data-variant=danger]'
      await evaluate(
        `document.querySelector(${JSON.stringify(dangerButton)}).disabled=true`,
      )
      await hover(null)
      const disabledBefore = await buttonSnapshot(dangerButton)
      await hover(dangerButton)
      assert.deepEqual(
        await buttonSnapshot(dangerButton),
        disabledBefore,
        'Disabled danger actions must remain neutral and stable.',
      )
      await evaluate(
        `document.querySelector(${JSON.stringify(dangerButton)}).disabled=false`,
      )
    }
    await writeFile(
      join(evidence, 'button-feedback.json'),
      JSON.stringify(buttonFeedback),
    )
    await evaluate(
      originalTheme === null
        ? "document.documentElement.removeAttribute('data-theme')"
        : `document.documentElement.dataset.theme=${JSON.stringify(originalTheme)}`,
    )
    await pointClick('.settings-back-button')
    await until(
      "!document.querySelector('.app-shell').classList.contains('is-settings-view')",
    )
    await evaluate(
      "window.__previousEditor=document.querySelector('.resource-document-panel.is-active .ProseMirror')",
    )
    let releaseBackground: (() => void) | undefined
    backgroundGate = new Promise((resolve) => {
      releaseBackground = resolve
    })
    await pointClick('.knowledge-entry')
    await until(
      "document.querySelector('.app-shell').classList.contains('is-knowledge-view')",
    )
    await until(() => backgroundWaiting)
    assert.equal(
      await evaluate(
        "window.__previousEditor===document.querySelector('.resource-document-panel.is-active .ProseMirror')",
      ),
      true,
    )
    assert.equal(
      await evaluate(
        "getComputedStyle(document.querySelector('.knowledge-content-surface')).visibility",
      ),
      'visible',
    )
    assert.equal(
      await evaluate("!!document.querySelector('.resource-placeholder-row')"),
      false,
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.resource-main').textContent.includes('正在')",
      ),
      false,
    )
    assert.ok(releaseBackground)
    backgroundGate = null
    releaseBackground()
    if (process.env.VELIN_TEST_NATIVE_POINTER === '1') {
      window.setFullScreen(true)
      await until(
        "document.querySelector('.app-shell').classList.contains('is-full-screen')",
      )
      await delay(500)
      for (const selector of [
        'button[aria-controls=sidebar-panel]',
        'button[aria-controls=knowledge-resource-navigation]',
      ]) {
        for (const expected of ['false', 'true']) {
          await pointClick(selector)
          assert.equal(
            await evaluate(
              `document.querySelector(${JSON.stringify(selector)}).getAttribute('aria-expanded')`,
            ),
            expected,
          )
        }
      }
      window.setFullScreen(false)
      await until(
        "!document.querySelector('.app-shell').classList.contains('is-full-screen')",
      )
      await delay(500)
    }
    // 放大实际渲染的两个状态，保留当前主题与 SVG 轮廓，供检查三角圆角。
    const collapseIcon = await evaluate<string>(
      "document.querySelector('.resource-toggle-holder svg').outerHTML",
    )
    await pointClick('button[aria-controls=knowledge-resource-navigation]')
    const expandIcon = await evaluate<string>(
      "document.querySelector('.resource-toggle-holder svg').outerHTML",
    )
    await pointClick('button[aria-controls=knowledge-resource-navigation]')
    const previewBounds = await evaluate<{
      x: number
      y: number
      width: number
      height: number
    }>(`(()=>{
      const preview=document.createElement('div');preview.id='icon-preview';preview.style.cssText='position:fixed;top:60px;left:60px;padding:32px;display:flex;gap:32px;z-index:9999;background:var(--color-canvas);color:var(--color-secondary)';
      for(const size of [16,32,96]) {
        const group=document.createElement('div');group.style.cssText='display:flex;align-items:center;gap:16px';group.innerHTML=${JSON.stringify(collapseIcon + expandIcon)};
        group.querySelectorAll('svg').forEach(svg=>{svg.style.width=size+'px';svg.style.height=size+'px'});preview.append(group);
      }
      document.body.append(preview);
      const box=preview.getBoundingClientRect();return {x:box.x,y:box.y,width:box.width,height:box.height};
    })()`)
    await evaluate(
      'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
    )
    await writeFile(
      join(evidence, 'rounded-icons.png'),
      await contents.capturePage(previewBounds).then((image) => image.toPNG()),
    )
    await evaluate("document.getElementById('icon-preview').remove()")
    const externalId = await evaluate<string>(
      "document.querySelector('.resource-document-panel.is-active').dataset.documentId",
    )
    const externalIndex = docs.findIndex((row) => row.id === externalId)
    const externalDocument = docs.splice(externalIndex, 1)[0]!
    await evaluate(
      "window.__unavailableEditor=document.querySelector('.resource-document-panel.is-active .ProseMirror');window.dispatchEvent(new Event('focus'))",
    )
    await until(
      "document.querySelector('.resource-document-panel.is-active .ProseMirror')?.getAttribute('contenteditable')==='false'&&document.querySelector('.resource-main').textContent.includes('当前页面已移入回收站')",
    )
    assert.equal(
      await evaluate(
        "window.__unavailableEditor===document.querySelector('.resource-document-panel.is-active .ProseMirror')",
      ),
      true,
    )
    docs.push(externalDocument)
    await pointClick('.knowledge-feedback.is-error .pill-button')
    await until(
      "document.querySelector('.resource-document-panel.is-active .ProseMirror')?.getAttribute('contenteditable')==='true'&&window.__unavailableEditor!==document.querySelector('.resource-document-panel.is-active .ProseMirror')",
    )
    await pointClick('button[aria-label=页面操作]')
    await until(
      "[...document.querySelectorAll('.resource-context-menu button')].some(button=>button.textContent==='移入回收站')",
    )
    const removedPage = await evaluate<string>(
      "document.querySelector('.resource-document-panel.is-active').dataset.documentId",
    )
    await evaluate(
      "[...document.querySelectorAll('.resource-context-menu button')].find(button=>button.textContent==='移入回收站').click()",
    )
    await until("!!document.querySelector('.confirmation-card')")
    await pointClick(
      '.confirmation-actions .pill-button[data-variant=danger-primary]',
    )
    await until(() => deletedBatches.has(removedPage))
    await until("!document.querySelector('.confirmation-card')")
    await openUtility('回收站')
    await until("!!document.querySelector('.knowledge-trash-row')")
    await writeFile(
      join(evidence, 'trash.png'),
      await contents.capturePage().then((image) => image.toPNG()),
    )
    await pointClick('.knowledge-trash-row .pill-button')
    await until(() => !deletedBatches.has(removedPage))
    await until(
      "document.querySelector('.knowledge-trash').textContent.includes('回收站为空')",
    )
    await pointClick('[aria-label=返回知识库]')
    await until("!document.querySelector('.knowledge-trash')")
    await until(
      `!!document.querySelector('[data-resource-id="${removedPage}"] > .resource-tree-link')`,
    )
    await pointClick(
      `[data-resource-id="${removedPage}"] > .resource-tree-link`,
    )
    await until(
      `document.querySelector('.resource-document-panel.is-active')?.dataset.documentId===${JSON.stringify(removedPage)}`,
    )
    await pointClick('button[aria-label=页面操作]')
    await evaluate(
      "[...document.querySelectorAll('.resource-context-menu button')].find(button=>button.textContent==='移入回收站').click()",
    )
    await until("!!document.querySelector('.confirmation-card')")
    await pointClick(
      '.confirmation-actions .pill-button[data-variant=danger-primary]',
    )
    await until(() => deletedBatches.has(removedPage))
    await until("!document.querySelector('.confirmation-card')")
    await openUtility('回收站')
    await until("!!document.querySelector('.knowledge-trash-row')")
    await pointClick('.knowledge-trash-row .panel-icon-action')
    await until("!!document.querySelector('.resource-context-menu')")
    await evaluate(
      "document.querySelector('.resource-context-menu button').click()",
    )
    await until("document.querySelectorAll('dialog[open]').length===1")
    await pointClick(
      '.confirmation-actions .pill-button[data-variant=danger-primary]',
    )
    await until(() => !notes.has(removedPage))
    await until("!document.querySelector('.confirmation-card')")
    assert.equal(
      await evaluate(
        "document.querySelector('.knowledge-trash').textContent.includes('回收站为空')",
      ),
      true,
    )
    await pointClick('[aria-label=返回知识库]')
    await until("!document.querySelector('.knowledge-trash')")
    await openUtility('组织管理')
    await until(
      "document.querySelectorAll('.organization-list .panel-row-navigation').length===2",
    )
    await evaluate(
      "[...document.querySelectorAll('.organization-list .panel-row-navigation')].find(button=>button.textContent.includes('colleague@example.test')).setAttribute('data-native-member','true')",
    )
    await pointClick('[data-native-member=true]')
    await until("!!document.querySelector('dialog[aria-label=编辑成员]')")
    await evaluate(
      "document.querySelector('dialog[aria-label=编辑成员] button[type=submit]').focus()",
    )
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' })
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' })
    await until(
      "document.activeElement===document.querySelector('dialog[aria-label=编辑成员] .dialog-heading button')",
    )
    assert.equal(
      await evaluate(
        "document.activeElement===document.querySelector('dialog[aria-label=编辑成员] .dialog-heading button')",
      ),
      true,
    )
    contents.sendInputEvent({
      type: 'keyDown',
      keyCode: 'Tab',
      modifiers: ['shift'],
    })
    contents.sendInputEvent({
      type: 'keyUp',
      keyCode: 'Tab',
      modifiers: ['shift'],
    })
    await until(
      "document.activeElement===document.querySelector('dialog[aria-label=编辑成员] button[type=submit]')",
    )
    assert.equal(
      await evaluate(
        "document.activeElement===document.querySelector('dialog[aria-label=编辑成员] button[type=submit]')",
      ),
      true,
    )
    await pointClick('dialog[aria-label=编辑成员] [aria-label=成员角色]')
    await until("!!document.querySelector('[role=option]')")
    await evaluate(
      "[...document.querySelectorAll('[role=option]')].find(option=>option.textContent==='公司管理员').setAttribute('data-native-admin-role','true')",
    )
    await pointClick('[data-native-admin-role=true]')
    await pointClick('dialog[aria-label=编辑成员] input[type=checkbox]')
    failOrganizationWrite = true
    let releaseOrganizationWrite: (() => void) | undefined
    organizationWriteGate = new Promise((resolve) => {
      releaseOrganizationWrite = resolve
    })
    await pointClick('dialog[aria-label=编辑成员] button[type=submit]')
    await until(
      "document.querySelector('dialog[aria-label=编辑成员] .dialog-heading button')?.disabled===true",
    )
    await pointClick('dialog[aria-label=编辑成员] .dialog-heading button')
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
    assert.equal(
      await evaluate("!!document.querySelector('dialog[aria-label=编辑成员]')"),
      true,
      'A guarded write must not be closed through its icon or Escape.',
    )
    organizationWriteGate = null
    assert.ok(releaseOrganizationWrite)
    releaseOrganizationWrite()

    await until(
      "document.querySelector('dialog[aria-label=编辑成员] [role=alert]')?.textContent.includes('测试成员保存失败')",
    )
    assert.equal(organization.members[1].enabled, true)
    failOrganizationWrite = false
    failOrganizationReadAfterWrite = true
    await pointClick('dialog[aria-label=编辑成员] button[type=submit]')
    await until(
      "!document.querySelector('dialog[aria-label=编辑成员]')&&document.querySelector('.organization-manager [role=alert]')?.textContent.includes('操作已完成')",
    )
    assert.equal(organization.members[1].enabled, false)
    assert.equal(
      await evaluate(
        "document.querySelector('.organization-toolbar .pill-button').disabled",
      ),
      true,
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.organization-list').textContent.includes('已停用')",
      ),
      true,
    )
    await pointClick('.organization-manager [role=alert] .pill-button')
    await until(
      "!document.querySelector('.organization-manager [role=alert]')&&!document.querySelector('.organization-toolbar .pill-button').disabled",
    )
    await evaluate(
      "[...document.querySelectorAll('.organization-manager .segmented-option')].find(button=>button.textContent==='权限组').click()",
    )
    await pointClick('.organization-toolbar .pill-button')
    await until(
      "!!document.querySelector('dialog[aria-label=新建权限组] input')",
    )
    await contents.insertText('项目组')
    await pointClick('dialog[aria-label=新建权限组] button[type=submit]')
    await until(
      "!document.querySelector('dialog[aria-label=新建权限组]')&&document.querySelector('.organization-list').textContent.includes('项目组')",
    )
    const createdOrganizationGroup = organization.groups.find(
      (group) => group.name === '项目组',
    )!
    await evaluate(
      "[...document.querySelectorAll('.organization-list .panel-row-navigation')].find(button=>button.textContent.includes('项目组')).setAttribute('data-native-group','true')",
    )
    await pointClick('[data-native-group=true]')
    await until(
      "!!document.querySelector('dialog[aria-label=编辑权限组] .organization-grant')",
    )
    await pointClick('dialog[aria-label=编辑权限组] .knowledge-checkbox input')
    await pointClick('dialog[aria-label=编辑权限组] .select-trigger')
    await until("!!document.querySelector('[role=option]')")
    await evaluate(
      "[...document.querySelectorAll('[role=option]')].find(option=>option.textContent==='可编辑').setAttribute('data-native-editor-role','true')",
    )
    await pointClick('[data-native-editor-role=true]')
    await pointClick('dialog[aria-label=编辑权限组] button[type=submit]')
    await until(
      "!document.querySelector('dialog[aria-label=编辑权限组]')&&!document.querySelector('.organization-toolbar .pill-button').disabled",
    )
    assert.equal(
      organizationGrants.get(createdOrganizationGroup.id)![0].role,
      'editor',
    )
    assert.ok(
      organization.members[0].groupIds.includes(createdOrganizationGroup.id),
    )
    await delay(200)
    await writeFile(
      join(evidence, 'organization-groups.png'),
      await contents.capturePage().then((image) => image.toPNG()),
    )
    await evaluate("document.documentElement.dataset.theme='dark'")
    await delay(200)
    await writeFile(
      join(evidence, 'organization-dark.png'),
      await contents.capturePage().then((image) => image.toPNG()),
    )
    await evaluate("document.documentElement.dataset.theme='light'")
    window.setSize(900, 700)
    await delay(200)
    assert.equal(
      await evaluate(
        "(()=>{const box=document.querySelector('.resource-management-page').getBoundingClientRect();return box.left>=0&&box.right<=innerWidth&&box.top>=0&&box.bottom<=innerHeight})()",
      ),
      true,
    )
    await writeFile(
      join(evidence, 'organization-narrow.png'),
      await contents.capturePage().then((image) => image.toPNG()),
    )
    window.setSize(1400, 900)
    await delay(200)
    await pointClick('[aria-label="权限组操作：项目组"]')
    await until("!!document.querySelector('.resource-context-menu')")
    await evaluate(
      "[...document.querySelectorAll('.resource-context-menu button')].find(button=>button.textContent==='删除权限组').click()",
    )
    await until("!!document.querySelector('.confirmation-card')")
    assert.equal(
      await evaluate("!!document.activeElement.closest('dialog[open]')"),
      true,
    )
    await pointClick(
      '.confirmation-actions .pill-button[data-variant=danger-primary]',
    )
    await until(
      "!document.querySelector('.confirmation-card')&&!document.querySelector('.organization-list').textContent.includes('项目组')",
    )
    assert.equal(organization.members.length, 2)
    assert.equal(organization.groups.length, 1)
    await pointClick('[aria-label=返回知识库]')
    await until("!document.querySelector('.organization-manager')")
    assert.equal(
      await evaluate(
        "document.activeElement?.getAttribute('aria-label')==='知识库选项'",
      ),
      true,
    )
    const retainedOrganizationGroups = organization.groups
    organization = { ...organization, groups: [] }
    await openUtility('组织管理')
    await until(
      "!!document.querySelector('.organization-manager')&&!document.querySelector('.organization-toolbar .pill-button').disabled",
    )
    await evaluate(
      "[...document.querySelectorAll('.organization-manager .segmented-option')].find(button=>button.textContent==='权限组').click()",
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.organization-list').textContent.includes('暂无权限组')&&!document.querySelector('.organization-list .panel-card')",
      ),
      true,
    )
    await writeFile(
      join(evidence, 'organization-empty.png'),
      await contents.capturePage().then((image) => image.toPNG()),
    )
    await pointClick('[aria-label=返回知识库]')
    await until("!document.querySelector('.organization-manager')")
    organization = { ...organization, groups: retainedOrganizationGroups }
    organizationDenied = true
    await openUtility('组织管理')
    await until(
      "!document.querySelector('.organization-manager')&&!document.querySelector('[aria-label=组织管理]')",
    )
    organizationDenied = false
    await evaluate("window.dispatchEvent(new Event('focus'))")
    await pointClick('[aria-label=知识库选项]')
    await until(
      "[...document.querySelectorAll('[role=menuitem]')].some(button=>button.textContent==='组织管理')",
    )
    await closeMenu()
    assert.equal(
      await evaluate("!!document.querySelector('.organization-manager')"),
      false,
    )
    await evaluate(
      originalTheme === null
        ? "document.documentElement.removeAttribute('data-theme')"
        : `document.documentElement.dataset.theme=${JSON.stringify(originalTheme)}`,
    )
    await evaluate('window.mountKnowledgeReference()')
    await until(
      "!!document.querySelector('#knowledge-reference-fixture .message-source-link')",
    )
    await pointClick('#knowledge-reference-fixture .message-source-link')
    await until(
      "document.querySelector('.knowledge-source-content')?.textContent==='第一段原文内容'",
    )
    failSource = true
    await pointClick(
      '.knowledge-source-reader .pill-button[data-variant=secondary]',
    )
    await until(
      "document.querySelector('.knowledge-source-reader [role=alert]')?.textContent.includes('测试来源读取失败')",
    )
    assert.equal(
      await evaluate(
        "document.querySelector('.knowledge-source-content').textContent",
      ),
      '第一段原文内容',
    )
    failSource = false
    await pointClick('.knowledge-source-reader [role=alert] .pill-button')
    await until(
      "document.querySelector('.knowledge-source-content')?.textContent==='第二段原文内容'",
    )
    await pointClick(
      '.knowledge-source-reader .pill-button[data-variant=secondary]',
    )
    await until(
      "document.querySelector('.knowledge-source-content')?.textContent==='第一段原文内容'",
    )
    await writeFile(
      join(evidence, 'native-source.png'),
      await contents.capturePage().then((image) => image.toPNG()),
    )
    await pointClick(
      '.knowledge-source-reader .pill-button[data-variant=outline]',
    )
    await until("!document.querySelector('.knowledge-source-reader')")
    await evaluate('window.unmountKnowledgeReference()')
    assert.equal(
      externalRequests,
      0,
      'The workspace must not request remote image or CDN resources.',
    )
    assert.deepEqual(errors, [])
    await writeFile(
      join(evidence, 'result.json'),
      JSON.stringify({
        nativeSourceReader: true,
        organizationManagement: true,
        pageMove: true,
        pagePublication: true,
        externalDeletionProtection: true,
        permanentDeletion: true,
        slashChildCreation: true,
        selectionFormatting: true,
        blockContextActions: true,
        trashRestore: true,
        buttonFeedback: true,
        capsuleActions: true,
        editing: true,
        recovery: true,
        hierarchy: true,
        focus: true,
        narrow: true,
        sidebarIndependence: true,
        titlebarAlignment: true,
        blockDragPreview: true,
        contextMenus: true,
        sharedResize: true,
        explicitNavigation: true,
        atomicDocumentSwitch: true,
        preservedExpansion: true,
        staleReadIsolation: true,
        failedNavigationDraftRecovery: true,
        nativePointer: process.env.VELIN_TEST_NATIVE_POINTER === '1',
        singleBlockHandle: true,
        reducedMotion: process.env.VELIN_TEST_REDUCED_MOTION === '1',
        remoteRequests: externalRequests,
      }),
    )
    app.exit(0)
  } catch (error) {
    if (window && !window.isDestroyed())
      await writeFile(
        join(evidence, 'failure.png'),
        await window.webContents.capturePage().then((image) => image.toPNG()),
      )
    process.stderr.write(
      (error instanceof Error ? error.stack : String(error)) + '\n',
    )
    app.exit(1)
  }
})
