import { Webhook } from 'svix'
import { headers } from 'next/headers'
import type { WebhookEvent } from '@clerk/nextjs/server'
import { db } from '@/lib/db'

export async function POST(req: Request) {
  const secret = process.env.CLERK_WEBHOOK_SECRET
  if (!secret) {
    console.error('CLERK_WEBHOOK_SECRET is not set')
    return new Response('Webhook not configured', { status: 500 })
  }

  const headersList = await headers()
  const svix_id = headersList.get('svix-id')
  const svix_timestamp = headersList.get('svix-timestamp')
  const svix_signature = headersList.get('svix-signature')

  if (!svix_id || !svix_timestamp || !svix_signature) {
    return new Response('Unauthorized', { status: 401 })
  }

  const body = await req.text()

  // The signature proves the request came from Clerk; this route is public, so this check is its only lock.
  let evt: WebhookEvent
  try {
    evt = new Webhook(secret).verify(body, {
      'svix-id': svix_id,
      'svix-timestamp': svix_timestamp,
      'svix-signature': svix_signature,
    }) as WebhookEvent
  } catch {
    return new Response('Unauthorized', { status: 401 })
  }

  // Clerk retries failed deliveries and may deliver out of order, so writes must be safe to repeat: upsert, not insert.
  if (evt.type === 'user.created' || evt.type === 'user.updated') {
    const { id, email_addresses, primary_email_address_id, first_name, last_name, image_url } = evt.data

    const primaryEmail =
      email_addresses.find((e) => e.id === primary_email_address_id)?.email_address ??
      email_addresses[0]?.email_address ??
      null

    const { error } = await db.from('users').upsert({
      id,
      email: primaryEmail,
      first_name,
      last_name,
      avatar_url: image_url,
      updated_at: new Date().toISOString(),
    })

    if (error) {
      console.error('Error syncing user:', error)
      return new Response('Error syncing user', { status: 500 })
    }
  }

  // Their sessions, messages and scorecards go too (ON DELETE CASCADE in the schema).
  if (evt.type === 'user.deleted' && evt.data.id) {
    const { error } = await db.from('users').delete().eq('id', evt.data.id)

    if (error) {
      console.error('Error deleting user:', error)
      return new Response('Error deleting user', { status: 500 })
    }
  }

  return new Response('Webhook processed', { status: 200 })
}
