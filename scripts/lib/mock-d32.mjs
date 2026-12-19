// VDesk D32 验收用 mock OpenAI 兼容服务（node:http，零第三方依赖）。
//
// 模拟「只支持文本的模型」：当请求里出现 image_url 内容时返回 HTTP 400
// （真实服务常见报错：Invalid content type image_url / model does not support image input）。
// 用于验证：所有模型都会尝试把 fs_read 读到的图片交给模型；接口因内容报错时自动降级为文件信息。
//
// 场景（按 messages 判断，不依赖请求间状态）：
//   1) 最后一条 user 文本含「看图」且还没有 fs_read 结果：返回 fs_read(imageNodeId) 工具调用
//   2) 收到 fs_read 结果且请求未被降级：正常流式回答 MOCK_IMAGE_OK_TEXT（模拟多模态模型）
//   3) 请求里出现降级说明（「无法交给当前模型」）：流式回答 MOCK_IMAGE_DEGRADE_TEXT
//   4) 其它：非流式 pong（设置页测试连接）
import http from 'node:http'

export const MOCK_IMAGE_OK_TEXT = '看过了：这张图是陶土橙色背景、中间一个白色 V 的卡片。'
export const MOCK_IMAGE_DEGRADE_TEXT = '当前模型无法接收图片内容，已降级为文件信息：d32-看图.png（image/png）。'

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

function nowSec() {
  return Math.floor(Date.now() / 1000)
}

function writeJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(
    status,
    Object.assign({}, CORS_HEADERS, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
    }),
  )
  res.end(body)
}

function sse(payload) {
  return 'data: ' + JSON.stringify(payload) + '\n\n'
}

function chunk(model, delta, finishReason) {
  return {
    id: 'chatcmpl-mock-d32',
    object: 'chat.completion.chunk',
    created: nowSec(),
    model: model,
    choices: [{ index: 0, delta: delta, finish_reason: finishReason === undefined ? null : finishReason }],
  }
}

function sleep(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms)
  })
}

function toolCallChunks(res, model, calls) {
  res.writeHead(200, SSE_HEADERS)
  for (let i = 0; i < calls.length; i++) {
    const call = calls[i]
    res.write(
      sse(
        chunk(
          model,
          {
            tool_calls: [
              {
                index: i,
                id: 'call_d32_' + ++callSeq,
                type: 'function',
                function: { name: call.name, arguments: JSON.stringify(call.args || {}) },
              },
            ],
          },
          null,
        ),
      ),
    )
  }
  res.write(sse(chunk(model, {}, 'tool_calls')))
  res.write('data: [DONE]\n\n')
  res.end()
}

async function streamText(res, model, text, sliceCount, delayMs) {
  res.writeHead(200, SSE_HEADERS)
  const chars = Array.from(text)
  const size = Math.max(1, Math.ceil(chars.length / sliceCount))
  const blocks = []
  for (let i = 0; i < chars.length; i += size) blocks.push(chars.slice(i, i + size).join(''))
  if (blocks.length === 0) blocks.push('')
  res.write(sse(chunk(model, { role: 'assistant', content: blocks[0] }, null)))
  for (let i = 1; i < blocks.length; i++) {
    if (delayMs > 0) await sleep(delayMs)
    res.write(sse(chunk(model, { content: blocks[i] }, null)))
  }
  res.write(sse(chunk(model, {}, 'stop')))
  res.write('data: [DONE]\n\n')
  res.end()
}

function readBody(req) {
  return new Promise(function (resolve, reject) {
    const chunks = []
    req.on('data', function (c) {
      chunks.push(c)
    })
    req.on('end', function () {
      const text = Buffer.concat(chunks).toString('utf8')
      if (!text) return resolve({})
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

function messageText(message) {
  if (!message) return ''
  if (typeof message.content === 'string') return message.content
  if (Array.isArray(message.content)) {
    return message.content
      .filter(function (part) {
        return part && part.type === 'text' && typeof part.text === 'string'
      })
      .map(function (part) {
        return part.text
      })
      .join('\n')
  }
  return ''
}

function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (!message || message.role !== 'user') continue
    const text = messageText(message)
    if (text) return text
  }
  return ''
}

function executed(messages, name) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (!message || !Array.isArray(message.tool_calls)) continue
    for (const call of message.tool_calls) {
      if (!call || !call.function || call.function.name !== name) continue
      for (let k = messages.length - 1; k >= 0; k--) {
        const row = messages[k]
        if (row && row.role === 'tool' && row.tool_call_id === call.id) {
          return { result: parseJson(row.content) }
        }
      }
      return { result: null }
    }
  }
  return null
}

function hasImagePart(messages) {
  return messages.some(function (message) {
    return (
      message &&
      message.role === 'user' &&
      Array.isArray(message.content) &&
      message.content.some(function (part) {
        return part && part.type === 'image_url'
      })
    )
  })
}

/**
 * 启动 mock 服务。
 * @param {{ imageNodeId?: string, rejectImages?: boolean }} options
 */
export async function startMockD32(options = {}) {
  const state = {
    imageNodeId: options.imageNodeId || null,
    rejectImages: options.rejectImages !== false,
    requests: [],
    imageRequests: 0,
    rejectedImageRequests: 0,
    degradeRequests: 0,
    lastRejectedReport: null,
  }

  const server = http.createServer(async function (req, res) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS)
      res.end()
      return
    }
    let body = {}
    try {
      body = await readBody(req)
    } catch (err) {
      body = {}
    }
    const messages = Array.isArray(body.messages) ? body.messages : []
    const model = body.model || 'mock-d32'
    const withImage = hasImagePart(messages)
    state.requests.push({ at: Date.now(), model: model, withImage: withImage, messages: messages })

    if (withImage) state.imageRequests++
    if (withImage && state.rejectImages) {
      state.rejectedImageRequests++
      state.lastRejectedReport = {
        at: Date.now(),
        // 记录被拒绝时工具结果里的 imageAttached，便于断言「先尝试、失败再降级」
        toolPayload: messages
          .filter(function (m) {
            return m && m.role === 'tool'
          })
          .map(function (m) {
            return String(m.content || '')
          })
          .find(function (text) {
            return text.indexOf('imageAttached') >= 0
          }) || null,
      }
      writeJson(res, 400, {
        error: {
          message: 'Invalid content type image_url: this model does not support image input',
          type: 'invalid_request_error',
        },
      })
      return
    }

    const degradeNote = messages.some(function (message) {
      return message && message.role === 'user' && messageText(message).indexOf('无法交给当前模型') >= 0
    })
    if (degradeNote) state.degradeRequests++

    const lastUser = lastUserText(messages)
    const readExecuted = executed(messages, 'fs_read')

    if (degradeNote) {
      await streamText(res, model, MOCK_IMAGE_DEGRADE_TEXT, 8, 0)
      return
    }
    if (lastUser.indexOf('图') >= 0 && !readExecuted && state.imageNodeId) {
      toolCallChunks(res, model, [{ name: 'fs_read', args: { id: state.imageNodeId } }])
      return
    }
    if (lastUser.indexOf('图') >= 0 && readExecuted) {
      await streamText(res, model, MOCK_IMAGE_OK_TEXT, 8, 0)
      return
    }
    writeJson(res, 200, {
      id: 'chatcmpl-mock-d32',
      object: 'chat.completion',
      model: model,
      choices: [{ index: 0, message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }],
    })
  })

  await new Promise(function (resolve) {
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  return {
    url: 'http://127.0.0.1:' + port + '/v1',
    port: port,
    state: state,
    setRejectImages(value) {
      state.rejectImages = !!value
    },
    setImageNodeId(value) {
      state.imageNodeId = value || null
    },
    close() {
      return new Promise(function (resolve) {
        server.close(function () {
          resolve()
        })
      })
    },
  }
}
