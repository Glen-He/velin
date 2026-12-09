import { z } from 'zod'
import { isValidStorageText } from './policy.js'
import { documentExtractionStatuses } from './attachments.js'

export const knowledgePolicy = {
  fileBytes: 50 * 1024 ** 2,
  storageBytes: 5 * 1024 ** 3,
  documents: 1000,
  bases: 1000,
  versions: 20,
  groups: 100,
  members: 2000,
  sources: 4,
  sourceExcerptCharacters: 250,
  testQueryCharacters: 1000,
} as const
export const knowledgeRevisionSchema = z
  .string()
  .regex(/^[1-9]\d*$/)
  .max(19)
  .refine(
    (value) =>
      value.length <= 19 &&
      /^[1-9]\d*$/.test(value) &&
      BigInt(value) <= 9223372036854775807n,
  )
const revision = knowledgeRevisionSchema
const name = z.string().trim().min(1).max(80).refine(isValidStorageText)
export const enterpriseMemberInputSchema = z
  .object({
    email: z
      .email()
      .max(320)
      .transform((value) => value.trim().toLowerCase()),
    role: z.enum(['admin', 'member']),
    enabled: z.boolean(),
    groupIds: z
      .array(z.uuid())
      .max(knowledgePolicy.groups)
      .refine((ids) => new Set(ids).size === ids.length),
    expectedRevision: revision,
  })
  .strict()
export const enterpriseGroupInputSchema = z
  .object({
    id: z.uuid(),
    name,
    expectedRevision: revision,
  })
  .strict()
const memberIds = z
  .array(z.string().min(1).max(200))
  .max(knowledgePolicy.members)
  .refine((ids) => new Set(ids).size === ids.length)
const baseGrants = z
  .array(
    z
      .object({
        baseId: z.uuid().transform((value) => value.toLowerCase()),
        role: z.enum(['reader', 'editor']),
      })
      .strict(),
  )
  .max(knowledgePolicy.bases)
  .refine(
    (grants) =>
      new Set(grants.map((grant) => grant.baseId)).size === grants.length,
  )
export const enterpriseGroupUpdateSchema = z
  .object({
    name,
    memberIds,
    baseGrants,
    expectedRevision: revision,
  })
  .strict()
export const enterpriseGroupDeleteSchema = z
  .object({ expectedRevision: revision })
  .strict()
export const enterpriseGroupDetailsSchema = z
  .object({
    id: z.uuid(),
    name,
    revision,
    members: z
      .array(
        z
          .object({
            userId: z.string().min(1).max(200),
            name: z.string(),
            email: z.email(),
            enabled: z.boolean(),
            assigned: z.boolean(),
          })
          .strict(),
      )
      .max(knowledgePolicy.members),
    bases: z
      .array(
        z
          .object({
            id: z.uuid(),
            name,
            archived: z.boolean(),
            role: z.enum(['reader', 'editor']).nullable(),
          })
          .strict(),
      )
      .max(knowledgePolicy.bases),
  })
  .strict()
export type EnterpriseGroupDetails = z.infer<
  typeof enterpriseGroupDetailsSchema
>
export type EnterpriseGroupUpdate = z.infer<typeof enterpriseGroupUpdateSchema>
const groupIds = z
  .array(z.uuid())
  .max(knowledgePolicy.groups)
  .refine((ids) => new Set(ids).size === ids.length)
export const knowledgeBaseInputSchema = z
  .object({
    id: z.uuid(),
    name,
    description: z.string().trim().max(1000).refine(isValidStorageText),
    groupIds,
    archived: z.boolean(),
    expectedRevision: z.union([z.literal('0'), revision]),
  })
  .strict()
export type KnowledgeBaseInput = z.infer<typeof knowledgeBaseInputSchema>
export const knowledgeBaseSchema = knowledgeBaseInputSchema
  .omit({ expectedRevision: true })
  .extend({
    revision,
    documentCount: z.number().int().nonnegative(),
    publishedCount: z.number().int().nonnegative(),
  })
  .strict()
export type KnowledgeBase = z.infer<typeof knowledgeBaseSchema>
export const knowledgeBaseListSchema = z
  .object({
    bases: z.array(knowledgeBaseSchema).max(knowledgePolicy.bases),
  })
  .strict()
export type KnowledgeBaseList = z.infer<typeof knowledgeBaseListSchema>
export const knowledgeImportSchema = z
  .object({
    baseId: z.uuid(),
    documentId: z.uuid(),
    versionId: z.uuid(),
    attachmentId: z.uuid(),
    expectedRevision: z.union([z.literal('0'), revision]),
  })
  .strict()
export const knowledgePublicationSchema = z
  .object({
    documentId: z.uuid(),
    versionId: z.uuid().nullable(),
    expectedRevision: revision,
  })
  .strict()
export const knowledgeSourceSchema = z
  .object({
    documentId: z.uuid(),
    versionId: z.uuid(),
    chunkId: z.uuid(),
    name: z.string().max(200),
    version: z.number().int().positive(),
    page: z.number().int().positive().nullable(),
    extractionStatus: z.enum(documentExtractionStatuses),
    excerpt: z.string().max(knowledgePolicy.sourceExcerptCharacters),
  })
  .strict()
export type KnowledgeSource = z.infer<typeof knowledgeSourceSchema>
export const enterpriseSnapshotSchema = z
  .object({
    revision,
    groups: z
      .array(z.object({ id: z.uuid(), name }).strict())
      .max(knowledgePolicy.groups),
    members: z
      .array(
        z
          .object({
            userId: z.string().min(1).max(200),
            email: z.email(),
            name: z.string(),
            role: z.enum(['admin', 'member']),
            enabled: z.boolean(),
            groupIds: z.array(z.uuid()).max(knowledgePolicy.groups),
          })
          .strict(),
      )
      .max(knowledgePolicy.members),
  })
  .strict()
export type EnterpriseSnapshot = z.infer<typeof enterpriseSnapshotSchema>
export const knowledgeDocumentSchema = z
  .object({
    kind: z.enum(['file', 'note']),
    id: z.uuid(),
    baseId: z.uuid(),
    title: z.string().min(1).max(200),
    revision,
    currentVersionId: z.uuid().nullable(),
    versions: z
      .array(
        z
          .object({
            id: z.uuid(),
            version: z.number().int().positive(),
            name: z.string().max(200),
            extractionStatus: z.enum(documentExtractionStatuses),
            createdAt: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .max(knowledgePolicy.versions),
  })
  .strict()
export type KnowledgeDocument = z.infer<typeof knowledgeDocumentSchema>
export const knowledgeDocumentPageSchema = z
  .object({
    documents: z.array(knowledgeDocumentSchema).max(50),
    nextCursor: z.uuid().nullable(),
  })
  .strict()
export type KnowledgeDocumentPage = z.infer<typeof knowledgeDocumentPageSchema>

export const knowledgeChunkPageSchema = z
  .object({
    name: z.string().max(200),
    version: z.number().int().positive(),
    extractionStatus: z.enum(documentExtractionStatuses),
    chunkCount: z.number().int().nonnegative(),
    characterCount: z.number().int().nonnegative(),
    chunks: z
      .array(
        z
          .object({
            position: z.number().int().nonnegative(),
            page: z.number().int().positive().nullable(),
            content: z.string().max(10_000),
          })
          .strict(),
      )
      .max(20),
    next: z.number().int().nonnegative().nullable(),
  })
  .strict()
export type KnowledgeChunkPage = z.infer<typeof knowledgeChunkPageSchema>
export const knowledgeRetrievalInputSchema = z
  .object({
    baseId: z.uuid(),
    query: z
      .string()
      .trim()
      .min(1)
      .max(knowledgePolicy.testQueryCharacters)
      .refine(isValidStorageText),
  })
  .strict()
export const knowledgeRetrievalResultSchema = z
  .object({
    revision,
    mode: z.literal('lexical'),
    query: z.string().max(knowledgePolicy.testQueryCharacters),
    elapsedMs: z.number().int().nonnegative(),
    publishedDocuments: z.number().int().nonnegative(),
    indexedChunks: z.number().int().nonnegative(),
    terms: z.array(z.string().max(64)).max(96),
    results: z
      .array(
        z
          .object({
            source: knowledgeSourceSchema,
            content: z.string().max(10_000),
            score: z.number().finite().nonnegative(),
            matchedTerms: z.array(z.string().max(64)).max(96),
          })
          .strict(),
      )
      .max(knowledgePolicy.sources),
  })
  .strict()
export type KnowledgeRetrievalResult = z.infer<
  typeof knowledgeRetrievalResultSchema
>
