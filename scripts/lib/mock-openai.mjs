// VDesk D8 验收用 mock OpenAI 兼容服务（node:http，零第三方依赖）。
//
// 用法：
//   import { startMockOpenAI } from './lib/mock-openai.mjs'
//   const mock = await startMockOpenAI()
//   mock.url      // http://127.0.0.1:<port>/v1（直接填进设置页「AI BaseURL」）
//   mock.requests // [{ method, path, at, body }]，每次 POST /chat/completions 记录一条
//   await mock.close()
//
// 场景（每次请求都按 messages 重新判断，不依赖请求间状态）：
//   非流式 / 仅一条 user 'ping'  -> JSON pong（设置页「测试连接」）
//   最后一条是普通 user 文本    -> 2 个 tool_calls：fs_list + ui_toast，并带 content
//   最后一条 role=tool 且已成功执行 fs_list、尚未执行 note_create -> note_create
//   最后一条 role=tool 且已成功执行 note_create -> 最终文本（无 tool_calls）
//   最后一条 user 文本含「删除」 -> note_delete，id 从历史 note_create 工具结果解析
//   最后一条 user 文本含「请批改下面这道主观题」 -> 非流式 JSON 阅卷结果（score/feedback）
//
// 流式协议：text/event-stream；content 拆 2-3 个 delta 块；tool_calls 用
// index/id/function.name/function.arguments 分片（arguments 一次给全）；结尾 finish_reason + [DONE]。
import http from 'node:http'

export const MOCK_NOTE_TITLE = '本周错题整理'
export const MOCK_NOTE_CONTENT = '[h2]本周错题整理[/h2]\n本周共有 3 道错题需要复习，建议每天复习 1 道。'
export const MOCK_NOTE_TAGS = ['AI 整理']
export const MOCK_MULTI_TEXT = '我先看看资料夹，然后帮你整理成笔记。'
export const MOCK_NOTE_CREATE_TEXT = '资料夹已查看，正在把错题整理成笔记。'
export const MOCK_FINAL_TEXT =
  '已完成：创建笔记《本周错题整理》，并已提示到消息条。下一步建议：在笔记本里补充解题思路。'
export const MOCK_FINAL_DELETE_TEXT =
  '已删除笔记《本周错题整理》。下一步建议：如需重新整理，可以让我再生成一份。'

/** 可选推理流（startMockOpenAI({ reasoning: true })）：模拟 DeepSeek reasoner 的 reasoning_content */

/** 阅卷场景（startMockOpenAI({ gradeScore, gradeFeedback }) 可覆盖）：AI 判题请求返回的 JSON */
export const MOCK_GRADE_SCORE = 5
export const MOCK_GRADE_FEEDBACK = '要点基本齐全，论证清晰；可再补充具体例子，且字数略少于要求，酌情扣 2 分。'
export const MOCK_REASONING = '先列出资料夹里的文件，确认有哪些内容可以整理，再把错题整理成笔记。'

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const SSE_HEADERS = Object.assign({}, CORS_HEADERS, {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no',
})

let callSeq = 0
// 真实 chat 历史只持久化 user/assistant 消息，不保存 role=tool 结果；
// 因此把最近一次成功 note_create 的 data.id 记在进程内，供后续「删除」请求兜底。
let lastNoteId = null

function nowSec() {
  return Math.floor(Date.now() / 1000)
}

function writeJson(res, status, payload) {
  const body = JSON.stringify(payload)
  const headers = Object.assign({}, CORS_HEADERS, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  })
  res.writeHead(status, headers)
  res.end(body)
}

function sseEvent(payload) {
  return 'data: ' + JSON.stringify(payload) + '\n\n'
}

function streamChunk(model, delta, finishReason) {
  return {
    id: 'chatcmpl-mock',
    object: 'chat.completion.chunk',
    created: nowSec(),
    model: model,
    choices: [
      {
        index: 0,
        delta: delta,
        finish_reason: finishReason === undefined ? null : finishReason,
      },
    ],
  }
}

function splitContent(text) {
  const chars = Array.from(String(text || ''))
  if (chars.length === 0) return []
  const parts = chars.length >= 9 ? 3 : 2
  const size = Math.ceil(chars.length / parts)
  const blocks = []
  for (let i = 0; i < chars.length; i += size) blocks.push(chars.slice(i, i + size).join(''))
  return blocks
}

function writeStream(res, model, reply) {
  res.writeHead(200, SSE_HEADERS)
  if (reply.reasoning) {
    for (const block of splitContent(reply.reasoning)) {
      res.write(sseEvent(streamChunk(model, { reasoning_content: block }, null)))
    }
  }
  const blocks = splitContent(reply.content)
  const first = { role: 'assistant', content: blocks.length > 0 ? blocks[0] : '' }
  res.write(sseEvent(streamChunk(model, first, null)))
  for (let i = 1; i < blocks.length; i++) {
    res.write(sseEvent(streamChunk(model, { content: blocks[i] }, null)))
  }
  const calls = reply.toolCalls || []
  for (let i = 0; i < calls.length; i++) {
    const call = calls[i]
    const id = 'call_mock_' + (++callSeq)
    res.write(
      sseEvent(
        streamChunk(
          model,
          {
            tool_calls: [
              {
                index: i,
                id: id,
                type: 'function',
                function: {
                  name: call.name,
                  arguments: JSON.stringify(call.args || {}),
                },
              },
            ],
          },
          null,
        ),
      ),
    )
  }
  const finishReason = reply.finishReason || (calls.length > 0 ? 'tool_calls' : 'stop')
  res.write(sseEvent(streamChunk(model, {}, finishReason)))
  res.write('data: [DONE]\n\n')
  res.end()
}

function readBody(req) {
  return new Promise(function (resolve, reject) {
    const chunks = []
    req.on('data', function (chunk) {
      chunks.push(chunk)
    })
    req.on('end', function () {
      const text = Buffer.concat(chunks).toString('utf8')
      if (!text) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(text))
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

function parseJson(value) {
  if (typeof value !== 'string') return null
  try {
    return JSON.parse(value)
  } catch (err) {
    return null
  }
}

function collectToolCalls(messages) {
  const out = []
  for (const message of messages) {
    if (!message || !Array.isArray(message.tool_calls)) continue
    for (const call of message.tool_calls) {
      out.push({
        id: call && call.id,
        name: call && call.function && call.function.name,
        args: call && call.function ? call.function.arguments : undefined,
      })
    }
  }
  return out
}

function findToolResult(messages, callId) {
  if (!callId) return null
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message && message.role === 'tool' && message.tool_call_id === callId) {
      return parseJson(message.content)
    }
  }
  return null
}

function executed(messages, name) {
  const calls = collectToolCalls(messages).filter(function (call) {
    return call.name === name
  })
  if (calls.length === 0) return null
  const call = calls[calls.length - 1]
  return { call: call, result: findToolResult(messages, call.id) }
}

function noteIdFromHistory(messages) {
  const created = executed(messages, 'note_create')
  if (
    created &&
    created.result &&
    created.result.ok &&
    created.result.data &&
    created.result.data.id
  ) {
    return String(created.result.data.id)
  }
  // 兜底：扫描所有 tool 结果里的笔记对象
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (!message || message.role !== 'tool') continue
    const parsed = parseJson(message.content)
    if (
      parsed &&
      parsed.ok &&
      parsed.data &&
      parsed.data.id &&
      parsed.data.title === MOCK_NOTE_TITLE
    ) {
      return String(parsed.data.id)
    }
  }
  return null
}

function lastMessage(messages) {
  return messages.length > 0 ? messages[messages.length - 1] : null
}

function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message && message.role === 'user') {
      return typeof message.content === 'string' ? message.content : ''
    }
  }
  return ''
}

function rememberNoteIds(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (!message || message.role !== 'tool') continue
    const parsed = parseJson(message.content)
    if (
      parsed &&
      parsed.ok &&
      parsed.data &&
      parsed.data.id &&
      parsed.data.title === MOCK_NOTE_TITLE
    ) {
      lastNoteId = String(parsed.data.id)
      return
    }
  }
}

function decideReply(body, opts) {
  opts = opts || {}
  const messages = Array.isArray(body.messages) ? body.messages : []
  const last = lastMessage(messages)
  const onlyPing =
    messages.length === 1 &&
    last &&
    last.role === 'user' &&
    String(last.content || '').trim() === 'ping'
  if (body.stream !== true || onlyPing) {
    return { kind: 'nonstream', content: 'pong', toolCalls: [], finishReason: 'stop' }
  }
  const userText = lastUserText(messages)
  if (last && last.role === 'user' && userText.indexOf('请批改下面这道主观题') >= 0) {
    const gradeScore = typeof opts.gradeScore === 'number' ? opts.gradeScore : MOCK_GRADE_SCORE
    const gradeFeedback =
      typeof opts.gradeFeedback === 'string' ? opts.gradeFeedback : MOCK_GRADE_FEEDBACK
    return {
      kind: 'nonstream',
      content: JSON.stringify({ score: gradeScore, feedback: gradeFeedback }),
      toolCalls: [],
      finishReason: 'stop',
    }
  }
  if (last && last.role === 'user' && userText.indexOf('删除') >= 0) {
    const noteId = noteIdFromHistory(messages) || lastNoteId
    return {
      kind: 'delete',
      content: '',
      noteId: noteId,
      toolCalls: [{ name: 'note_delete', args: { id: noteId || 'note_missing' } }],
      finishReason: 'tool_calls',
    }
  }
  const noteDelete = executed(messages, 'note_delete')
  const noteCreate = executed(messages, 'note_create')
  const fsList = executed(messages, 'fs_list')
  if (last && last.role === 'user') {
    return {
      kind: 'multi',
      content: MOCK_MULTI_TEXT,
      toolCalls: [
        { name: 'fs_list', args: { scope: 'resource' } },
        { name: 'ui_toast', args: { message: '正在整理资料夹…' } },
      ],
      finishReason: 'tool_calls',
    }
  }
  if (last && last.role === 'tool') {
    if (noteDelete && noteDelete.result && noteDelete.result.ok) {
      return {
        kind: 'final-delete',
        content: MOCK_FINAL_DELETE_TEXT,
        toolCalls: [],
        finishReason: 'stop',
      }
    }
    if (noteCreate && noteCreate.result && noteCreate.result.ok) {
      return { kind: 'final', content: MOCK_FINAL_TEXT, toolCalls: [], finishReason: 'stop' }
    }
    if (fsList && fsList.result && fsList.result.ok) {
      return {
        kind: 'note-create',
        content: MOCK_NOTE_CREATE_TEXT,
        toolCalls: [
          {
            name: 'note_create',
            args: {
              title: MOCK_NOTE_TITLE,
              content: MOCK_NOTE_CONTENT,
              tags: MOCK_NOTE_TAGS,
            },
          },
        ],
        finishReason: 'tool_calls',
      }
    }
  }
  return { kind: 'fallback', content: MOCK_FINAL_TEXT, toolCalls: [], finishReason: 'stop' }
}

/**
 * 启动 mock 服务。
 * @param {{ host?: string, reasoning?: boolean }} [options] reasoning=true 时流式返回 reasoning_content 推理增量
 * @returns {Promise<{ url: string, origin: string, port: number, requests: Array<{method:string,path:string,at:string,body:object}>, close: () => Promise<void> }>}
 */
export async function startMockOpenAI(options) {
  const opts = options || {}
  const host = opts.host || '127.0.0.1'
  const requests = []
  const server = http.createServer(function (req, res) {
    const requestUrl = new URL(req.url || '/', 'http://' + host)
    const pathname = requestUrl.pathname
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS)
      res.end()
      return
    }
    if (req.method === 'GET' && (pathname === '/health' || pathname === '/v1/health')) {
      writeJson(res, 200, { ok: true, service: 'mock-openai', requests: requests.length })
      return
    }
    const isChat =
      req.method === 'POST' &&
      (pathname === '/v1/chat/completions' ||
        pathname === '/chat/completions' ||
        pathname.slice(-'/chat/completions'.length) === '/chat/completions')
    if (!isChat) {
      writeJson(res, 404, {
        error: { message: 'mock 未实现：' + String(req.method) + ' ' + pathname },
      })
      return
    }
    readBody(req)
      .then(function (body) {
        requests.push({
          method: req.method,
          path: pathname,
          at: new Date().toISOString(),
          body: body,
        })
        if (body && Array.isArray(body.messages)) rememberNoteIds(body.messages)
        const reply = decideReply(body || {}, opts)
        if (opts.reasoning && reply.kind !== 'nonstream') reply.reasoning = MOCK_REASONING
        const model = body && body.model ? body.model : 'mock-model'
        if (reply.kind === 'nonstream') {
          writeJson(res, 200, {
            id: 'chatcmpl-mock',
            object: 'chat.completion',
            created: nowSec(),
            model: model,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: reply.content },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          })
          return
        }
        writeStream(res, model, reply)
      })
      .catch(function (err) {
        writeJson(res, 400, { error: { message: 'mock 解析请求体失败：' + err.message } })
      })
  })
  await new Promise(function (resolve, reject) {
    server.once('error', reject)
    server.listen(0, host, resolve)
  })
  const address = server.address()
  const port = address && typeof address === 'object' ? address.port : 0
  const origin = 'http://' + host + ':' + port
  return {
    url: origin + '/v1',
    origin: origin,
    port: port,
    requests: requests,
    async close() {
      try {
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
      } catch (err) {
        // ignore
      }
      await new Promise(function (resolve) {
        server.close(function () {
          resolve()
        })
      })
    },
  }
}
