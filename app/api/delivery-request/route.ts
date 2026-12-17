import nodemailer from 'nodemailer'
import { NextResponse } from 'next/server'

type FormSource = 'delivery' | 'etrn'
type FormPayload = Record<string, unknown> & { source?: unknown; website?: unknown }

const MAX_LENGTHS: Record<string, number> = {
  name: 120,
  contact: 160,
  message: 3000,
  situation: 3000,
}

const EMAIL_PATTERN = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)+$/
const TELEGRAM_PATTERN = /^@[a-zA-Z0-9_]{5,32}$/
const MAX_BODY_BYTES = 32 * 1024

function isEmail(value: string) {
  if (value.length > 254 || !EMAIL_PATTERN.test(value)) return false
  const [local, domain] = value.split('@')
  return local.length <= 64 && !local.startsWith('.') && !local.endsWith('.') && !local.includes('..') && domain.split('.').every(label => label.length <= 63)
}

async function readBody(request: Request): Promise<unknown> {
  const declaredLength = request.headers.get('content-length')
  if (declaredLength && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > MAX_BODY_BYTES)) throw new Error('Invalid size')
  if (!request.body) throw new Error('Empty body')
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    length += value.byteLength
    if (length > MAX_BODY_BYTES) {
      void reader.cancel()
      throw new Error('Body too large')
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
}

function text(value: unknown, maxLength = 0) {
  if (typeof value !== 'string') return ''

  const sanitized = value
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  return maxLength > 0 ? sanitized.slice(0, maxLength) : sanitized
}

function field(payload: FormPayload, name: keyof typeof MAX_LENGTHS) {
  return text(payload[name], MAX_LENGTHS[name])
}

function hasOverlongField(payload: FormPayload) {
  return Object.entries(MAX_LENGTHS).some(([name, maxLength]) =>
    typeof payload[name] === 'string' && payload[name].trim().length > maxLength,
  )
}

function isSource(value: unknown): value is FormSource {
  return value === 'delivery' || value === 'etrn'
}

function invalid(message: string) {
  return NextResponse.json({ message }, { status: 400 })
}

export async function POST(request: Request) {
  let payload: FormPayload

  try {
    const body = await readBody(request)
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid payload')
    payload = body as FormPayload
  } catch {
    return invalid('Некорректные данные формы.')
  }

  if (payload.consent !== true) return invalid('Необходимо согласие на обработку персональных данных.')

  if (text(payload.website, 200)) {
    return invalid('Не удалось отправить обращение.')
  }

  if (!isSource(payload.source)) return invalid('Неизвестный тип обращения.')
  if (hasOverlongField(payload)) return invalid('Одно из полей слишком длинное.')

  const contact = field(payload, 'contact')
  if (!contact) return invalid('Укажите контакт для связи.')
  if (contact.includes('@') && !isEmail(contact) && !TELEGRAM_PATTERN.test(contact)) return invalid('Проверьте контакт для связи.')

  const source = payload.source
  const name = field(payload, 'name')
  const submittedAt = new Intl.DateTimeFormat('ru-RU', {
    dateStyle: 'medium',
    timeStyle: 'medium',
    timeZone: 'Europe/Moscow',
  }).format(new Date())

  let subject: string
  let lines: string[]

  if (source === 'etrn') {
    const situation = field(payload, 'situation')
    if (!name || !situation) return invalid('Заполните обязательные поля.')

    subject = '[Сайт ВИР-ТРАНС] Вопрос по ЭТрН с сайта Вир-Транс'
    lines = [
      'Тип обращения: ЭТрН',
      `Имя: ${name}`,
      `Контакт: ${contact}`,
      `Описание ситуации: ${situation}`,
      'Страница: /etrn',
      `Дата и время отправки: ${submittedAt}`,
      'Согласие на обработку персональных данных: предоставлено; документ /consent/request, редакция из утверждённого архива от 14.10.2026.',
    ]
  } else {
    const message = field(payload, 'message')
    if (!message) return invalid('Заполните обязательные поля.')

    subject = '[Сайт ВИР-ТРАНС] Новая заявка с сайта Вир-Транс'
    lines = [
      'Тип обращения: Заявка с сайта',
      `Контакт: ${contact}`,
      `Сообщение: ${message}`,
      `Дата и время отправки: ${submittedAt}`,
      'Согласие на обработку персональных данных: предоставлено; документ /consent/request, редакция из утверждённого архива от 14.10.2026.',
    ]
  }

  const host = process.env.SMTP_HOST
  const port = Number(process.env.SMTP_PORT)
  const secure = process.env.SMTP_SECURE
  const user = process.env.SMTP_USER
  const password = process.env.SMTP_PASSWORD
  const to = process.env.FORM_TO_EMAIL
  const cc = process.env.FORM_CC_ENABLED === 'true' ? process.env.FORM_CC_EMAIL?.trim() : undefined

  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || port === 25 || (secure !== 'true' && secure !== 'false') || !user || !isEmail(user) || !password || !to || !isEmail(to)) {
    console.error('Form email is not configured')
    return NextResponse.json({ message: 'Сервис отправки временно недоступен.' }, { status: 503 })
  }

  try {
    const transport = nodemailer.createTransport({
      host, port, secure: secure === 'true', requireTLS: true,
      auth: { user, pass: password },
      connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 10000,
    })
    const result = await transport.sendMail({
      from: user,
      to,
      ...(cc && isEmail(cc) && cc.toLowerCase() !== to.toLowerCase() ? { cc } : {}),
      subject,
      text: lines.join('\n'),
      ...(isEmail(contact) ? { replyTo: contact } : {}),
    })

    if (!result.accepted.some((recipient: string | { address: string }) =>
      (typeof recipient === 'string' ? recipient : recipient.address).toLowerCase() === to.toLowerCase()
    )) {
      console.error('Form email recipient rejected')
      return NextResponse.json({ message: 'Сервис отправки временно недоступен.' }, { status: 503 })
    }
    if (result.rejected.length) console.warn('Form email additional recipient rejected')
  } catch {
    console.error('Form email delivery failed')
    return NextResponse.json({ message: 'Сервис отправки временно недоступен.' }, { status: 503 })
  }

  return NextResponse.json({ message: 'Спасибо. Сообщение отправлено.' })
}
