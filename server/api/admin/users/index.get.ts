export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  return useDb().prepare(
    'SELECT id, username, is_admin AS isAdmin, created_at AS createdAt FROM users ORDER BY username'
  ).all().map((u: any) => ({ ...u, isAdmin: !!u.isAdmin }))
})
