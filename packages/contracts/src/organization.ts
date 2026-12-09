import { z } from 'zod'
import {
  enterpriseSnapshotSchema,
  enterpriseGroupDetailsSchema,
  enterpriseGroupInputSchema,
  enterpriseGroupUpdateSchema,
  enterpriseGroupDeleteSchema,
  enterpriseMemberInputSchema,
} from './knowledge.js'

export const organizationCommandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('readOrganization') }).strict(),
  z
    .object({
      action: z.literal('saveMember'),
      input: enterpriseMemberInputSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('createGroup'),
      input: enterpriseGroupInputSchema,
    })
    .strict(),
  z.object({ action: z.literal('readGroup'), groupId: z.uuid() }).strict(),
  z
    .object({
      action: z.literal('saveGroup'),
      groupId: z.uuid(),
      input: enterpriseGroupUpdateSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('deleteGroup'),
      groupId: z.uuid(),
      input: enterpriseGroupDeleteSchema,
    })
    .strict(),
])
export type OrganizationCommand = z.infer<typeof organizationCommandSchema>
export const organizationResultSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('accessDenied') }).strict(),
  z
    .object({
      action: z.literal('readOrganization'),
      organization: enterpriseSnapshotSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('readGroup'),
      group: enterpriseGroupDetailsSchema,
    })
    .strict(),
  z.object({ action: z.literal('saveMember'), ok: z.literal(true) }).strict(),
  z.object({ action: z.literal('createGroup'), ok: z.literal(true) }).strict(),
  z.object({ action: z.literal('saveGroup'), ok: z.literal(true) }).strict(),
  z.object({ action: z.literal('deleteGroup'), ok: z.literal(true) }).strict(),
])
export type OrganizationResult = z.infer<typeof organizationResultSchema>
export const organizationRequestSchema = z
  .object({
    accountId: z.string().min(1).max(200),
    command: organizationCommandSchema,
  })
  .strict()
export const organizationIpcChannels = {
  execute: 'organization:execute',
} as const

// 只映射固定业务入口；Renderer 无法提供 URL、方法、请求头或任意 API 路径。
export function organizationEndpoint(command: OrganizationCommand) {
  switch (command.action) {
    case 'readOrganization':
      return { path: '/api/enterprise', method: 'GET' as const }
    case 'saveMember':
      return {
        path: '/api/enterprise',
        method: 'PUT' as const,
        body: command.input,
      }
    case 'createGroup':
      return {
        path: '/api/enterprise',
        method: 'POST' as const,
        body: command.input,
      }
    case 'readGroup':
      return {
        path: `/api/enterprise/groups/${command.groupId}`,
        method: 'GET' as const,
      }
    case 'saveGroup':
      return {
        path: `/api/enterprise/groups/${command.groupId}`,
        method: 'PATCH' as const,
        body: command.input,
      }
    case 'deleteGroup':
      return {
        path: `/api/enterprise/groups/${command.groupId}`,
        method: 'DELETE' as const,
        body: command.input,
      }
  }
}
