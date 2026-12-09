import { pageFromMarkdown } from '@velin/contracts/page-markdown'
import { emptyPage, pagePlainText } from '@velin/contracts/page-content'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { hashPassword } from 'better-auth/crypto'
import { attachmentUploadHeaders } from '@velin/contracts/attachments'
import {
  workspaceResultSchema,
  type WorkspaceCommand,
} from '@velin/contracts/knowledge-workspace'
const databaseUrl = process.env.VELIN_TEST_DATABASE_URL
if (databaseUrl) {
  assert.match(new URL(databaseUrl).pathname, /^\/velin_.*test$/)
  Object.assign(process.env, {
    DATABASE_URL: databaseUrl,
    NODE_ENV: 'test',
    EMAIL_TRANSPORT: 'console',
    APP_URL: 'http://localhost:3000',
    PASSKEY_RP_ID: 'localhost',
    BETTER_AUTH_SECRET: 'workspace-fixture-secret-at-least-32-characters',
    DEEPSEEK_API_KEY: 'fixture',
  })
}
test(
  'native knowledge workspace uses Velin identity, least privilege and conflict-safe working documents',
  { skip: !databaseUrl, timeout: 60_000 },
  async (suite) => {
    const { databasePool: db } = await import(
      '../../src/lib/database/connection'
    )
    const { auth } = await import('../../src/lib/auth/server')
    const { createApiFixture } = await import('../request-api')
    const api = await createApiFixture(),
      context = await auth.$context
    const users = Array.from({ length: 5 }, () => crypto.randomUUID()),
      cookies: string[] = [],
      bases: string[] = []
    const groupId = crypto.randomUUID(),
      noteId = crypto.randomUUID()
    function headers(index = 0) {
      return {
        cookie: cookies[index],
        origin: 'http://localhost:3000',
        'content-type': 'application/json',
        [attachmentUploadHeaders.accountId]: users[index],
      }
    }
    function request(
      command: unknown,
      index = 0,
      patch: Record<string, string> = {},
    ) {
      return api.request('/api/knowledge/workspace', {
        method: 'POST',
        headers: { ...headers(index), ...patch },
        body: JSON.stringify(command),
      })
    }
    async function execute(command: WorkspaceCommand, index = 0) {
      const r = await request(command, index)
      assert.equal(r.status, 200, await r.clone().text())
      return workspaceResultSchema.parse(await r.json())
    }
    async function access(baseId: string) {
      const r = await execute({ action: 'readAccess', baseId })
      assert.equal(r.action, 'readAccess')
      return r.access
    }
    try {
      for (const [index, id] of users.entries()) {
        await db.query(
          'insert into "user"(id,name,email,"emailVerified") values($1,$2,$3,true)',
          [id, `Workspace fixture ${index}`, `${id}@example.test`],
        )
        await context.internalAdapter.createAccount({
          userId: id,
          accountId: id,
          providerId: 'credential',
          password: await hashPassword('Workspace-fixture-1234!'),
        })
        const r = await api.request('/api/auth/sign-in/email', {
          method: 'POST',
          headers: {
            origin: 'http://localhost:3000',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            email: `${id}@example.test`,
            password: 'Workspace-fixture-1234!',
          }),
        })
        assert.equal(r.status, 200)
        cookies.push(
          r.headers
            .getSetCookie()
            .map((s) => s.split(';', 1)[0])
            .join('; '),
        )
      }
      await db.query(
        "insert into enterprise_member(user_id,role) values($1,'member'),($2,'member'),($3,'member'),($4,'admin')",
        users.slice(0, 4),
      )
      await db.query('insert into enterprise_group(id,name) values($1,$2)', [
        groupId,
        `Workspace group ${users[0]}`,
      ])
      await db.query(
        'insert into enterprise_group_member(group_id,user_id) values($1,$2)',
        [groupId, users[2]],
      )
      suite.afterEach(async () => {
        await db.query('delete from "rateLimit" where key=any($1)', [
          users.flatMap((id) => [
            `knowledge:read:${id}`,
            `knowledge:write:${id}`,
            `workspace:write:${id}`,
          ]),
        ])
      })
      const personal = crypto.randomUUID(),
        team = crypto.randomUUID()
      bases.push(personal, team)
      await suite.test(
        'same-session HTTP enforces origin, intended account and verified active identity',
        async () => {
          const anonymous = await api.request('/api/knowledge/workspace', {
            method: 'POST',
            headers: {
              origin: 'http://localhost:3000',
              'content-type': 'application/json',
            },
            body: JSON.stringify({ action: 'listBases' }),
          })
          assert.equal(anonymous.status, 401)
          assert.equal(
            (
              await request({ action: 'listBases' }, 0, {
                origin: 'https://foreign.example',
              })
            ).status,
            403,
          )
          assert.equal(
            (
              await request({ action: 'listBases' }, 0, {
                [attachmentUploadHeaders.accountId]: users[1],
              })
            ).status,
            409,
          )
          await db.query(
            'update "user" set "emailVerified"=false where id=$1',
            [users[4]],
          )
          assert.equal((await request({ action: 'listBases' }, 4)).status, 403)
          await db.query('update "user" set "emailVerified"=true where id=$1', [
            users[4],
          ])
        },
      )
      await suite.test(
        'private bases do not become visible to company administrators or unrelated users',
        async () => {
          await execute({
            action: 'createBase',
            id: personal,
            name: '私人草稿库',
            scope: 'personal',
          })
          await execute({
            action: 'createBase',
            id: team,
            name: '研发团队资料',
            scope: 'organization',
          })
          for (const index of [1, 2, 3, 4]) {
            const list = await execute({ action: 'listBases' }, index)
            assert.equal(list.action, 'listBases')
            assert.ok(!list.bases.some((b) => bases.includes(b.id)))
            assert.equal(
              (
                await request(
                  { action: 'listDocuments', baseId: personal, before: null },
                  index,
                )
              ).status,
              404,
            )
          }
          assert.equal(
            (
              await request(
                {
                  action: 'createBase',
                  id: crypto.randomUUID(),
                  name: '外部账号团队',
                  scope: 'organization',
                },
                4,
              )
            ).status,
            403,
          )
          const web = await api.request('/api/knowledge/bases', {
            headers: headers(3),
          })
          assert.equal(web.status, 200)
          assert.ok(
            !(await web.json()).bases.some((b: { id: string }) =>
              bases.includes(b.id),
            ),
          )
          const forged = await api.request('/api/knowledge/bases', {
            method: 'PUT',
            headers: headers(3),
            body: JSON.stringify({
              id: personal,
              name: '越权重命名',
              description: '',
              groupIds: [],
              archived: false,
              expectedRevision: '0',
            }),
          })
          assert.equal(forged.status, 404)
        },
      )
      await suite.test(
        'personal home and nested pages preserve bodies and reject invalid parents, cycles and depth overflow',
        async () => {
          const home = await Promise.all([
            execute({ action: 'ensureHome' }, 4),
            execute({ action: 'ensureHome' }, 4),
          ])
          assert.equal(home[0].action, 'ensureHome')
          assert.equal(home[1].action, 'ensureHome')
          assert.equal(home[0].base.id, home[1].base.id)
          bases.push(home[0].base.id)
          const parentPageId = crypto.randomUUID(),
            nestedId = crypto.randomUUID()
          const command: WorkspaceCommand = {
            action: 'saveNote',
            documentId: parentPageId,
            baseId: personal,
            content: pageFromMarkdown('父页面自己的正文'),
            expectedRevision: '0',
            mutationId: crypto.randomUUID(),
            parentId: null,
            title: '项目资料',
          }
          const created = await execute(command)
          assert.equal(created.action, 'saveNote')
          assert.deepEqual(await execute(command), created)
          await execute({
            action: 'saveNote',
            documentId: nestedId,
            baseId: personal,
            content: pageFromMarkdown('子页面自己的正文'),
            expectedRevision: '0',
            mutationId: crypto.randomUUID(),
            parentId: parentPageId,
            title: '会议记录',
          })
          const docId = crypto.randomUUID()
          await execute({
            action: 'saveNote',
            baseId: personal,
            parentId: nestedId,
            documentId: docId,
            title: '会议.md',
            content: pageFromMarkdown('嵌套中文'),
            expectedRevision: '0',
            mutationId: crypto.randomUUID(),
          })
          const tree = await execute({ action: 'listTree', baseId: personal })
          assert.equal(tree.action, 'listTree')
          assert.equal(
            tree.documents.find((d) => d.id === docId)?.parentId,
            nestedId,
          )
          const rows = await execute({
            action: 'listDocuments',
            baseId: personal,
            parentId: parentPageId,
            before: null,
          })
          assert.equal(rows.action, 'listDocuments')
          assert.deepEqual(
            rows.documents.map((d) => d.id),
            [nestedId],
          )
          assert.equal(
            (
              await request({
                ...command,
                documentId: crypto.randomUUID(),
                baseId: team,
                parentId: parentPageId,
              })
            ).status,
            404,
          )
          assert.equal(
            (
              await request({
                ...command,
                documentId: crypto.randomUUID(),
                parentId: docId,
              })
            ).status,
            200,
          )
          const parent = await execute({
            action: 'readNote',
            documentId: parentPageId,
          })
          assert.equal(parent.action, 'readNote')
          assert.equal(parent.note.format, 'page')
          assert.equal(pagePlainText(parent.note.content), '父页面自己的正文')
          assert.equal(
            (await request({ ...command, parentId: nestedId })).status,
            409,
          )
          await assert.rejects(
            db.query('update knowledge_document set parent_id=$2 where id=$1', [
              parentPageId,
              docId,
            ]),
            /cyclic|deep/,
          )
          const fileId = crypto.randomUUID()
          await db.query(
            "insert into knowledge_document(id,base_id,title,kind) values($1,$2,'只读附件','file')",
            [fileId, personal],
          )
          assert.equal(
            (
              await request({
                ...command,
                documentId: crypto.randomUUID(),
                mutationId: crypto.randomUUID(),
                parentId: fileId,
              })
            ).status,
            404,
          )
          assert.equal(
            (
              await request({
                action: 'createFolder',
                id: crypto.randomUUID(),
                baseId: personal,
                parentId: null,
                title: '旧入口',
              })
            ).status,
            400,
          )
          let deepest = docId
          for (let depth = 4; depth <= 32; depth++) {
            const id = crypto.randomUUID()
            await execute({
              action: 'saveNote',
              baseId: personal,
              documentId: id,
              parentId: deepest,
              title: `第 ${depth} 层`,
              content: emptyPage(),
              expectedRevision: '0',
              mutationId: crypto.randomUUID(),
            })
            deepest = id
          }
          assert.equal(
            (
              await request({
                ...command,
                documentId: crypto.randomUUID(),
                mutationId: crypto.randomUUID(),
                parentId: deepest,
              })
            ).status,
            409,
          )
          const move = {
            action: 'movePage' as const,
            baseId: personal,
            documentId: nestedId,
            parentId: null,
            expectedRevision: '1',
            mutationId: crypto.randomUUID(),
          }
          assert.equal(
            (
              await request({
                ...move,
                documentId: parentPageId,
                parentId: docId,
              })
            ).status,
            409,
          )
          assert.equal((await request({ ...move, baseId: team })).status, 404)
          assert.equal(
            (await request({ ...move, documentId: fileId, parentId: deepest }))
              .status,
            409,
          )
          const moved = await execute(move)
          assert.equal(moved.action, 'movePage')
          assert.equal(moved.document.parentId, null)
          assert.deepEqual(await execute(move), moved)
          assert.equal(
            (await request({ ...move, parentId: parentPageId })).status,
            409,
          )
          assert.equal(
            (
              await request({
                ...move,
                mutationId: crypto.randomUUID(),
                parentId: parentPageId,
              })
            ).status,
            409,
          )
          const unchangedChild = await execute({
            action: 'readNote',
            documentId: docId,
          })
          assert.equal(unchangedChild.action, 'readNote')
          assert.equal(unchangedChild.note.document.parentId, nestedId)
          await execute({
            ...move,
            parentId: parentPageId,
            expectedRevision: moved.document.revision,
            mutationId: crypto.randomUUID(),
          })
          const rename = {
            action: 'renameEntry' as const,
            documentId: parentPageId,
            title: '研发资料',
            expectedRevision: created.note.document.revision,
          }
          await execute(rename)
          assert.equal((await request(rename)).status, 409)
          assert.equal(
            (await request({ ...rename, expectedRevision: '2' }, 3)).status,
            404,
          )
          const recent = await execute({ action: 'listRecent' })
          assert.equal(recent.action, 'listRecent')
          assert.ok(recent.documents.some((d) => d.id === docId))
          const otherRecent = await execute({ action: 'listRecent' }, 3)
          assert.equal(otherRecent.action, 'listRecent')
          assert.ok(!otherRecent.documents.some((d) => d.id === docId))
        },
      )
      await suite.test(
        'company-managed library readers see only published snapshots and file previews obey the same boundary',
        async () => {
          const companyBase = crypto.randomUUID(),
            draft = crypto.randomUUID(),
            published = crypto.randomUUID(),
            file = crypto.randomUUID()
          bases.push(companyBase)
          await db.query('insert into knowledge_base(id,name) values($1,$2)', [
            companyBase,
            'Company ' + companyBase,
          ])
          await db.query(
            "insert into knowledge_base_group_access(base_id,group_id,role) values($1,$2,'reader')",
            [companyBase, groupId],
          )
          await db.query(
            "insert into knowledge_document(id,base_id,title,kind) values($1,$4,'机密草稿标题','note'),($2,$4,'尚未发布的新标题','note'),($3,$4,'导入文件','file')",
            [draft, published, file, companyBase],
          )
          await db.query(
            "insert into knowledge_note_content(document_id,body,plain_text,mutation_id,updated_by) values($1,$5::jsonb,'未发布的正文',$3,$4),($2,$6::jsonb,'修改后的机密草稿',$3,$4)",
            [
              draft,
              published,
              crypto.randomUUID(),
              users[3],
              JSON.stringify(pageFromMarkdown('未发布的正文')),
              JSON.stringify(pageFromMarkdown('修改后的机密草稿')),
            ],
          )
          await db.query(
            'update knowledge_document set parent_id=$2 where id=$1',
            [published, draft],
          )
          const bytes = Buffer.from('已经发布的正文')
          const versionId = crypto.randomUUID(),
            fileVersion = crypto.randomUUID()
          for (const [id, documentId, name] of [
            [versionId, published, '已发布标题'],
            [fileVersion, file, '报告.pdf'],
          ]) {
            await db.query(
              "insert into knowledge_version(id,document_id,version_number,name,mime_type,size_bytes,sha256,extraction_status,created_by) values($1,$2,1,$3,'text/plain',$4,$5,'complete',$6)",
              [
                id,
                documentId,
                name,
                bytes.length,
                createHash('sha256').update(bytes).digest('hex'),
                users[3],
              ],
            )
            await db.query(
              'update knowledge_document set current_version_id=$2 where id=$1',
              [documentId, id],
            )
          }
          await db.query(
            'insert into knowledge_page_snapshot(version_id,body) values($1,$2::jsonb)',
            [versionId, JSON.stringify(pageFromMarkdown(bytes.toString()))],
          )
          await db.query(
            'insert into knowledge_source_chunk(version_id,chunk_index,data) values($1,0,$2)',
            [versionId, bytes],
          )
          await db.query(
            "insert into knowledge_chunk(id,version_id,position,content,terms) values($1,$2,0,'报告提取的文本','{}')",
            [crypto.randomUUID(), fileVersion],
          )
          const tree = await execute(
            { action: 'listTree', baseId: companyBase },
            2,
          )
          assert.equal(tree.action, 'listTree')
          assert.equal(tree.documents.length, 2)
          assert.equal(
            tree.documents.find((d) => d.id === published)?.parentId,
            null,
          )
          const roots = await execute(
            {
              action: 'listDocuments',
              baseId: companyBase,
              parentId: null,
              before: null,
            },
            2,
          )
          assert.equal(roots.action, 'listDocuments')
          assert.ok(roots.documents.some((d) => d.id === published))
          assert.equal(
            (
              await request(
                {
                  action: 'listDocuments',
                  baseId: companyBase,
                  parentId: draft,
                  before: null,
                },
                2,
              )
            ).status,
            404,
          )
          assert.ok(!tree.documents.some((d) => d.id === draft))
          assert.equal(
            tree.documents.find((d) => d.id === published)?.title,
            '已发布标题',
          )
          assert.equal(
            (await request({ action: 'readNote', documentId: draft }, 2))
              .status,
            404,
          )
          const snapshot = await execute(
            { action: 'readNote', documentId: published },
            2,
          )
          assert.equal(snapshot.action, 'readNote')
          assert.equal(snapshot.note.format, 'page')
          assert.equal(pagePlainText(snapshot.note.content), bytes.toString())
          assert.equal(snapshot.note.document.title, '已发布标题')
          assert.equal(snapshot.note.document.parentId, null)
          const sourcePage = await execute(
            { action: 'readSource', versionId, page: null, after: null },
            2,
          )
          assert.equal(sourcePage.action, 'readSource')
          assert.equal(sourcePage.source.name, '已发布标题')
          assert.equal(
            (
              await request(
                { action: 'readSource', versionId, page: null, after: null },
                4,
              )
            ).status,
            404,
          )
          const preview = await execute(
            { action: 'readNote', documentId: file },
            2,
          )
          assert.equal(preview.action, 'readNote')
          assert.equal(preview.note.content, '报告提取的文本')
          assert.equal(
            (await request({ action: 'readNote', documentId: published }, 3))
              .status,
            200,
          )
          const beforeDeleteRevision = (
            await db.query(
              'select revision::text from enterprise_state where id',
            )
          ).rows[0].revision
          await execute(
            {
              action: 'trashPage',
              baseId: companyBase,
              documentId: published,
              expectedRevision: snapshot.note.document.revision,
              mutationId: crypto.randomUUID(),
            },
            3,
          )
          assert.notEqual(
            (
              await db.query(
                'select revision::text from enterprise_state where id',
              )
            ).rows[0].revision,
            beforeDeleteRevision,
          )
          for (const index of [2, 3])
            assert.equal(
              (
                await api.request(
                  `/api/knowledge/versions/${versionId}/source`,
                  { headers: headers(index) },
                )
              ).status,
              404,
            )
          assert.equal(
            (await request({ action: 'readNote', documentId: published }, 3))
              .status,
            404,
          )
          const publication = await api.request('/api/knowledge/documents', {
            method: 'PATCH',
            headers: headers(3),
            body: JSON.stringify({
              documentId: published,
              versionId,
              expectedRevision: '2',
            }),
          })
          assert.equal(publication.status, 404)
          assert.equal(
            (
              await request(
                { action: 'readSource', versionId, page: null, after: null },
                2,
              )
            ).status,
            404,
          )
          const trash = await execute({ action: 'listTrash' }, 3)
          assert.equal(trash.action, 'listTrash')
          const deleted = trash.entries.find((row) => row.id === published)!
          await execute(
            {
              action: 'restorePage',
              baseId: companyBase,
              documentId: published,
              expectedRevision: deleted.revision,
              mutationId: crypto.randomUUID(),
            },
            3,
          )
          assert.equal(
            (
              await api.request(`/api/knowledge/versions/${versionId}/source`, {
                headers: headers(2),
              })
            ).status,
            200,
          )
          await execute(
            {
              action: 'trashPage',
              baseId: companyBase,
              documentId: file,
              expectedRevision: preview.note.document.revision,
              mutationId: crypto.randomUUID(),
            },
            3,
          )
          const fileTrash = await execute({ action: 'listTrash' }, 3)
          assert.equal(fileTrash.action, 'listTrash')
          await execute(
            {
              action: 'purgePage',
              baseId: companyBase,
              documentId: file,
              expectedRevision: fileTrash.entries.find(
                (row) => row.id === file,
              )!.revision,
              mutationId: crypto.randomUUID(),
            },
            3,
          )
          assert.equal(
            (
              await db.query('select 1 from knowledge_version where id=$1', [
                fileVersion,
              ])
            ).rowCount,
            0,
          )
          assert.equal(
            (
              await db.query(
                'select 1 from knowledge_chunk where version_id=$1',
                [fileVersion],
              )
            ).rowCount,
            0,
          )
          await db.query(
            'update knowledge_base set archived=true where id=$1',
            [companyBase],
          )
          assert.equal(
            (await request({ action: 'readNote', documentId: published }, 2))
              .status,
            404,
          )
          const recent = await execute({ action: 'listRecent' }, 2)
          assert.equal(recent.action, 'listRecent')
          assert.ok(!recent.documents.some((d) => d.baseId === companyBase))
        },
      )
      const mutationId = crypto.randomUUID()
      await suite.test(
        'structured page saves are idempotent, empty-safe and conflict-safe without consuming publication versions',
        async () => {
          const command: WorkspaceCommand = {
            action: 'saveNote',
            documentId: noteId,
            baseId: team,
            title: '团队说明.md',
            content: pageFromMarkdown(''),
            expectedRevision: '0',
            mutationId,
          }
          const first = await execute(command)
          assert.equal(first.action, 'saveNote')
          assert.equal(first.note.format, 'page')
          assert.equal(pagePlainText(first.note.content), '')
          const repeated = await execute(command)
          assert.deepEqual(repeated, first)
          assert.equal(
            (
              await request({
                ...command,
                content: pageFromMarkdown('different'),
              })
            ).status,
            409,
          )
          const next = await execute({
            ...command,
            content: pageFromMarkdown('# 研发说明\n\n中文正文与权限验证。'),
            expectedRevision: first.note.document.revision,
            mutationId: crypto.randomUUID(),
          })
          assert.equal(next.action, 'saveNote')
          const revision = next.note.document.revision
          const concurrent = await Promise.all(
            ['A', 'B'].map((content) =>
              request({
                ...command,
                content: pageFromMarkdown(content),
                expectedRevision: revision,
                mutationId: crypto.randomUUID(),
              }),
            ),
          )
          assert.deepEqual(concurrent.map((r) => r.status).sort(), [200, 409])
          assert.equal(
            (
              await db.query(
                'select 1 from knowledge_version where document_id=$1',
                [noteId],
              )
            ).rowCount,
            0,
          )
        },
      )
      await suite.test(
        'direct users and department groups inherit read/edit roles and cannot administer permissions',
        async () => {
          const current = await access(team)
          await execute({
            action: 'saveAccess',
            baseId: team,
            expectedRevision: current.base.revision,
            companyReadable: false,
            users: [{ userId: users[1], role: 'reader' }],
            groups: [{ groupId, role: 'editor' }],
          })
          const read = await execute(
            { action: 'readNote', documentId: noteId },
            1,
          )
          assert.equal(read.action, 'readNote')
          const save: WorkspaceCommand = {
            action: 'saveNote',
            documentId: noteId,
            baseId: team,
            title: '团队说明.md',
            content: pageFromMarkdown('组成员编辑'),
            expectedRevision: read.note.document.revision,
            mutationId: crypto.randomUUID(),
          }
          assert.equal((await request(save, 1)).status, 404)
          await execute(save, 2)
          assert.equal(
            (await request({ action: 'readAccess', baseId: team }, 2)).status,
            404,
          )
          assert.equal(
            (await request({ action: 'readAccess', baseId: team }, 3)).status,
            404,
          )
          const stale = await request({
            action: 'saveAccess',
            baseId: team,
            expectedRevision: current.base.revision,
            companyReadable: true,
            users: [],
            groups: [],
          })
          assert.equal(stale.status, 409)
        },
      )
      await suite.test(
        'trash preserves independent deletion batches, restores hierarchy and fences concurrent or unauthorized writes',
        async () => {
          const baseId = crypto.randomUUID()
          bases.push(baseId)
          await execute({
            action: 'createBase',
            id: baseId,
            name: '页面生命周期',
            scope: 'organization',
          })
          const current = await access(baseId)
          await execute({
            action: 'saveAccess',
            baseId,
            expectedRevision: current.base.revision,
            companyReadable: false,
            groups: [],
            users: [
              { userId: users[1], role: 'editor' },
              { userId: users[2], role: 'reader' },
            ],
          })
          const root = crypto.randomUUID(),
            child = crypto.randomUUID(),
            grandchild = crypto.randomUUID(),
            independent = crypto.randomUUID()
          const revisionBefore = (
            await db.query(
              'select revision::text from enterprise_state where id',
            )
          ).rows[0].revision
          for (const [id, parent] of [
            [root, null],
            [child, root],
            [grandchild, child],
            [independent, root],
          ] as const)
            await execute({
              action: 'saveNote',
              documentId: id,
              baseId,
              parentId: parent,
              title: '生命周期页面',
              content: pageFromMarkdown('保留正文'),
              expectedRevision: '0',
              mutationId: crypto.randomUUID(),
            })
          async function revision(id: string) {
            return (
              await db.query(
                'select revision::text from knowledge_document where id=$1',
                [id],
              )
            ).rows[0].revision as string
          }
          async function command(
            action: 'trashPage' | 'restorePage' | 'purgePage',
            documentId: string,
          ) {
            return {
              action,
              documentId,
              baseId,
              expectedRevision: await revision(documentId),
              mutationId: crypto.randomUUID(),
            }
          }
          await execute(await command('trashPage', independent), 1)
          const deletion = await command('trashPage', root)
          const removed = await execute(deletion, 1)
          assert.equal(removed.action, 'trashPage')
          assert.equal(removed.documentIds.length, 3)
          assert.deepEqual(await execute(deletion, 1), removed)
          assert.equal(
            (await request({ ...deletion, documentId: independent }, 1)).status,
            409,
          )
          assert.equal(
            (await request({ action: 'readNote', documentId: root })).status,
            404,
          )
          assert.equal(
            (
              await request({
                action: 'saveNote',
                documentId: root,
                baseId,
                title: '非法恢复',
                content: emptyPage(),
                expectedRevision: await revision(root),
                mutationId: crypto.randomUUID(),
              })
            ).status,
            409,
          )
          assert.equal(
            (
              await request({
                action: 'saveNote',
                documentId: crypto.randomUUID(),
                baseId,
                parentId: root,
                title: '非法子项',
                content: emptyPage(),
                expectedRevision: '0',
                mutationId: crypto.randomUUID(),
              })
            ).status,
            404,
          )
          const tree = await execute({ action: 'listTree', baseId })
          assert.equal(tree.action, 'listTree')
          assert.equal(tree.documents.length, 0)
          const trash = await execute({ action: 'listTrash' })
          assert.equal(trash.action, 'listTrash')
          assert.equal(
            trash.entries.find((row) => row.id === root)?.pageCount,
            3,
          )
          assert.ok(trash.entries.some((row) => row.id === independent))
          const hidden = await execute({ action: 'listTrash' }, 2)
          assert.equal(hidden.action, 'listTrash')
          assert.ok(!hidden.entries.some((row) => row.baseId === baseId))
          assert.equal(
            (await request(await command('restorePage', root), 2)).status,
            404,
          )
          assert.equal(
            (await request(await command('purgePage', root), 1)).status,
            404,
          )
          const restore = await command('restorePage', root)
          await execute(restore, 1)
          await execute(restore, 1)
          const reopened = await execute({
            action: 'readNote',
            documentId: grandchild,
          })
          assert.equal(reopened.action, 'readNote')
          assert.equal(reopened.note.format, 'page')
          assert.equal(pagePlainText(reopened.note.content), '保留正文')
          assert.equal(reopened.note.document.parentId, child)
          assert.equal(
            (await request({ action: 'readNote', documentId: independent }))
              .status,
            404,
          )
          await execute(await command('restorePage', independent), 1)
          await execute(await command('trashPage', independent), 1)
          await execute(await command('trashPage', root), 1)
          await execute(await command('restorePage', independent), 1)
          const detached = await execute({
            action: 'readNote',
            documentId: independent,
          })
          assert.equal(detached.action, 'readNote')
          assert.equal(detached.note.document.parentId, null)
          const purge = await command('purgePage', root)
          const purged = await execute(purge)
          assert.deepEqual(await execute(purge), purged)
          assert.equal(
            (
              await db.query(
                'select 1 from knowledge_document where id=any($1::uuid[])',
                [[root, child, grandchild]],
              )
            ).rowCount,
            0,
          )
          assert.equal(
            (await request({ ...purge, mutationId: crypto.randomUUID() }))
              .status,
            404,
          )
          const revisionAfter = (
            await db.query(
              'select revision::text from enterprise_state where id',
            )
          ).rows[0].revision
          // 团队空间的四次移入、三次恢复和一次清除各推进一次公司修订号。
          // 重放与被拒绝的请求不推进修订号。
          assert.equal(BigInt(revisionAfter) - BigInt(revisionBefore), 8n)
          assert.equal(
            (
              await db.query(
                'select count(*)::int as count from enterprise_audit where target_id=$1',
                [root],
              )
            ).rows[0].count > 0,
            true,
          )
        },
      )
      await suite.test(
        'revocation, company visibility, archival and disabled accounts are enforced again on each request',
        async () => {
          let current = await access(team)
          await execute({
            action: 'saveAccess',
            baseId: team,
            expectedRevision: current.base.revision,
            companyReadable: false,
            users: [],
            groups: [],
          })
          for (const index of [1, 2])
            assert.equal(
              (await request({ action: 'readNote', documentId: noteId }, index))
                .status,
              404,
            )
          const revokedRecent = await execute({ action: 'listRecent' }, 1)
          assert.equal(revokedRecent.action, 'listRecent')
          assert.ok(!revokedRecent.documents.some((d) => d.id === noteId))
          current = await access(team)
          await execute({
            action: 'saveAccess',
            baseId: team,
            expectedRevision: current.base.revision,
            companyReadable: true,
            users: [],
            groups: [],
          })
          await execute({ action: 'readNote', documentId: noteId }, 3)
          assert.equal(
            (await request({ action: 'readNote', documentId: noteId }, 4))
              .status,
            404,
          )
          current = await access(team)
          await execute({
            action: 'updateBase',
            baseId: team,
            name: current.base.name,
            archived: true,
            expectedRevision: current.base.revision,
          })
          const note = await execute({ action: 'readNote', documentId: noteId })
          assert.equal(note.action, 'readNote')
          assert.equal(
            (
              await request({
                action: 'saveNote',
                documentId: noteId,
                baseId: team,
                title: '团队说明.md',
                content: pageFromMarkdown('归档后写入'),
                expectedRevision: note.note.document.revision,
                mutationId: crypto.randomUUID(),
              })
            ).status,
            409,
          )
          const privateAccess = await access(personal)
          assert.equal(
            (
              await request({
                action: 'saveAccess',
                baseId: personal,
                expectedRevision: privateAccess.base.revision,
                companyReadable: true,
                users: [],
                groups: [],
              })
            ).status,
            400,
          )
          await db.query(
            'update enterprise_member set enabled=false where user_id=$1',
            [users[0]],
          )
          assert.equal(
            (await request({ action: 'readNote', documentId: noteId })).status,
            404,
          )
          await execute({
            action: 'listDocuments',
            baseId: personal,
            before: null,
          })
          await db.query('update "user" set disabled_at=now() where id=$1', [
            users[0],
          ])
          assert.equal((await request({ action: 'listBases' })).status, 401)
        },
      )
    } finally {
      await db.query(
        'update knowledge_document set parent_id=null where base_id=any($1::uuid[])',
        [bases],
      )
      await db.query(
        'delete from knowledge_document where base_id=any($1::uuid[])',
        [bases],
      )
      await db.query('delete from knowledge_base where id=any($1::uuid[])', [
        bases,
      ])
      await db.query('delete from enterprise_group where id=$1', [groupId])
      await db.query('delete from "user" where id=any($1::text[])', [users])
      await db.query('delete from "rateLimit" where key=any($1)', [
        users.flatMap((id) => [
          `knowledge:read:${id}`,
          `knowledge:write:${id}`,
          `workspace:write:${id}`,
        ]),
      ])
      await db.end()
    }
  },
)
