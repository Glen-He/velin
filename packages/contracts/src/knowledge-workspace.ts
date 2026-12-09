import { z } from 'zod'
import { isValidStorageText } from './policy.js'
import { pageContentSchema } from './page-content.js'
import {
  knowledgeChunkPageSchema,
  knowledgeRevisionSchema,
  knowledgePolicy,
} from './knowledge.js'

const revision = knowledgeRevisionSchema
const label = z.string().trim().min(1).max(80).refine(isValidStorageText)
export const workspaceRoleSchema = z.enum(['reader', 'editor', 'manager'])
export const workspaceBaseSchema = z
  .object({
    id: z.uuid(),
    ownerUserId: z.string().nullable(),
    name: label,
    scope: z.enum(['personal', 'organization']),
    role: workspaceRoleSchema,
    revision,
    archived: z.boolean(),
    companyReadable: z.boolean(),
    documentCount: z.number().int().nonnegative(),
  })
  .strict()
export type WorkspaceBase = z.infer<typeof workspaceBaseSchema>
export const workspaceDocumentSchema = z
  .object({
    id: z.uuid(),
    baseId: z.uuid(),
    title: z.string().min(1).max(200),
    revision,
    kind: z.enum(['note', 'file']),
    parentId: z.uuid().nullable(),
    createdByName: z.string().nullable(),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict()
export type WorkspaceDocument = z.infer<typeof workspaceDocumentSchema>
export const workspaceTrashEntrySchema = workspaceDocumentSchema
  .extend({
    deletedAt: z.number().int().nonnegative(),
    deletedByName: z.string().nullable(),
    pageCount: z.number().int().positive(),
    canPurge: z.boolean(),
  })
  .strict()
export type WorkspaceTrashEntry = z.infer<typeof workspaceTrashEntrySchema>
export const workspaceNoteSchema = z.discriminatedUnion('format', [
  z
    .object({
      format: z.literal('page'),
      document: workspaceDocumentSchema
        .extend({ kind: z.literal('note') })
        .strict(),
      content: pageContentSchema,
    })
    .strict(),
  z
    .object({
      format: z.literal('text'),
      document: workspaceDocumentSchema
        .extend({ kind: z.literal('file') })
        .strict(),
      content: z.string().max(100_000),
    })
    .strict(),
])
export type WorkspaceNote = z.infer<typeof workspaceNoteSchema>
export type WorkspacePage = Extract<WorkspaceNote, { format: 'page' }>

export const workspacePublicationSchema = z
  .object({
    document: workspaceDocumentSchema,
    currentVersionId: z.uuid().nullable(),
    draftChanged: z.boolean(),
    archived: z.boolean(),
    versions: z
      .array(
        z
          .object({
            id: z.uuid(),
            version: z.number().int().positive(),
            name: z.string().min(1).max(200),
            createdAt: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .max(knowledgePolicy.versions),
  })
  .strict()
export type WorkspacePublication = z.infer<typeof workspacePublicationSchema>

const users = z
  .array(
    z
      .object({ userId: z.string().min(1).max(200), role: workspaceRoleSchema })
      .strict(),
  )
  .max(200)
const groups = z
  .array(
    z
      .object({ groupId: z.uuid(), role: z.enum(['reader', 'editor']) })
      .strict(),
  )
  .max(100)
export const workspaceAccessSchema = z
  .object({
    base: workspaceBaseSchema,
    users,
    groups,
    directory: z
      .array(
        z
          .object({ userId: z.string(), name: z.string(), email: z.email() })
          .strict(),
      )
      .max(2000),
    availableGroups: z
      .array(z.object({ id: z.uuid(), name: z.string() }).strict())
      .max(100),
    canShare: z.boolean(),
  })
  .strict()
export type WorkspaceAccess = z.infer<typeof workspaceAccessSchema>
export const workspaceRecentSchema = workspaceDocumentSchema
  .extend({ visitedAt: z.number().nonnegative() })
  .strict()
export const workspacePersonSchema = z
  .object({
    userId: z.string().min(1).max(200),
    name: z.string().min(1).max(254),
  })
  .strict()
export type WorkspacePerson = z.infer<typeof workspacePersonSchema>
export const workspaceCommandSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('readPublication'),
      baseId: z.uuid(),
      documentId: z.uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal('publishPage'),
      baseId: z.uuid(),
      documentId: z.uuid(),
      expectedRevision: revision,
      mutationId: z.uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal('setPublication'),
      baseId: z.uuid(),
      documentId: z.uuid(),
      versionId: z.uuid().nullable(),
      expectedRevision: revision,
      mutationId: z.uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal('readSource'),
      versionId: z.uuid(),
      page: z.number().int().min(1).max(1000).nullable(),
      after: z.number().int().min(0).max(1000000).nullable(),
    })
    .strict(),
  z
    .object({
      action: z.literal('movePage'),
      baseId: z.uuid(),
      documentId: z.uuid(),
      parentId: z.uuid().nullable(),
      expectedRevision: revision,
      mutationId: z.uuid(),
    })
    .strict(),
  z.object({ action: z.literal('listBases') }).strict(),
  z.object({ action: z.literal('ensureHome') }).strict(),
  z.object({ action: z.literal('listRecent') }).strict(),
  z.object({ action: z.literal('listPeople') }).strict(),
  z.object({ action: z.literal('listTrash') }).strict(),
  ...(['trashPage', 'restorePage', 'purgePage'] as const).map((action) =>
    z
      .object({
        action: z.literal(action),
        baseId: z.uuid(),
        documentId: z.uuid(),
        expectedRevision: revision,
        mutationId: z.uuid(),
      })
      .strict(),
  ),
  z.object({ action: z.literal('listTree'), baseId: z.uuid() }).strict(),
  z
    .object({
      action: z.literal('renameEntry'),
      documentId: z.uuid(),
      title: z.string().trim().min(1).max(200).refine(isValidStorageText),
      expectedRevision: revision,
    })
    .strict(),
  z
    .object({
      action: z.literal('createBase'),
      id: z.uuid(),
      name: label,
      scope: z.enum(['personal', 'organization']),
    })
    .strict(),
  z
    .object({
      action: z.literal('listDocuments'),
      baseId: z.uuid(),
      before: z.uuid().nullable(),
      parentId: z.uuid().nullable().optional(),
    })
    .strict(),
  z.object({ action: z.literal('readNote'), documentId: z.uuid() }).strict(),
  z
    .object({
      action: z.literal('saveNote'),
      documentId: z.uuid(),
      baseId: z.uuid(),
      title: z.string().trim().min(1).max(200).refine(isValidStorageText),
      content: pageContentSchema,
      expectedRevision: z.union([z.literal('0'), revision]),
      mutationId: z.uuid(),
      parentId: z.uuid().nullable().optional(),
    })
    .strict(),
  z.object({ action: z.literal('readAccess'), baseId: z.uuid() }).strict(),
  z
    .object({
      action: z.literal('saveAccess'),
      baseId: z.uuid(),
      expectedRevision: revision,
      companyReadable: z.boolean(),
      users,
      groups,
    })
    .strict(),
  z
    .object({
      action: z.literal('updateBase'),
      baseId: z.uuid(),
      name: label,
      archived: z.boolean(),
      expectedRevision: revision,
    })
    .strict(),
])
export type WorkspaceCommand = z.infer<typeof workspaceCommandSchema>
export const workspaceResultSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('readPublication'),
      publication: workspacePublicationSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('publishPage'),
      publication: workspacePublicationSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('setPublication'),
      publication: workspacePublicationSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('readSource'),
      source: knowledgeChunkPageSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('movePage'),
      document: workspaceDocumentSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('listTrash'),
      entries: z.array(workspaceTrashEntrySchema).max(1000),
    })
    .strict(),
  ...(['trashPage', 'restorePage', 'purgePage'] as const).map((action) =>
    z
      .object({
        action: z.literal(action),
        baseId: z.uuid(),
        documentIds: z.array(z.uuid()).max(1000),
      })
      .strict(),
  ),
  z
    .object({ action: z.literal('ensureHome'), base: workspaceBaseSchema })
    .strict(),
  z
    .object({
      action: z.literal('listTree'),
      documents: z.array(workspaceDocumentSchema).max(1000),
    })
    .strict(),
  z
    .object({
      action: z.literal('listRecent'),
      documents: z.array(workspaceRecentSchema).max(50),
    })
    .strict(),
  z
    .object({
      action: z.literal('listPeople'),
      people: z.array(workspacePersonSchema).max(2000),
    })
    .strict(),
  z
    .object({
      action: z.literal('renameEntry'),
      document: workspaceDocumentSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('listBases'),
      bases: z.array(workspaceBaseSchema).max(1000),
      canCreateOrganization: z.boolean(),
      canManageOrganization: z.boolean(),
    })
    .strict(),
  z
    .object({ action: z.literal('createBase'), base: workspaceBaseSchema })
    .strict(),
  z
    .object({
      action: z.literal('listDocuments'),
      documents: z.array(workspaceDocumentSchema).max(50),
      nextCursor: z.uuid().nullable(),
    })
    .strict(),
  z
    .object({ action: z.literal('readNote'), note: workspaceNoteSchema })
    .strict(),
  z
    .object({ action: z.literal('saveNote'), note: workspaceNoteSchema })
    .strict(),
  z
    .object({ action: z.literal('readAccess'), access: workspaceAccessSchema })
    .strict(),
  z
    .object({ action: z.literal('saveAccess'), base: workspaceBaseSchema })
    .strict(),
  z
    .object({ action: z.literal('updateBase'), base: workspaceBaseSchema })
    .strict(),
])
export type WorkspaceResult = z.infer<typeof workspaceResultSchema>
export const workspaceIpcChannels = { execute: 'knowledge:workspace' } as const

export const workspaceRequestSchema = z
  .object({
    accountId: z.string().min(1).max(200),
    command: workspaceCommandSchema,
  })
  .strict()
