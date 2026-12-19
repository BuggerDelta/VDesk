// VDesk D27 验收用 mock OpenAI 兼容服务（node:http，零第三方依赖）。
//
// 场景（按 messages 判断，不依赖请求间状态）：
//   1) 最后一条 user 文本含「看图」：先返回 fs_read(imageNodeId)；拿到 tool 结果后返回最终文本
//   2) 最后一条 user 文本含「命题」：先返回 question_generate 工具调用；拿到 tool 结果后返回最终文本
//   3) system prompt 含「命题器」（question_generate 内部调用）：慢速流式返回 2 道题的 JSON 数组
//   4) 其它：非流式 pong（设置页测试连接）
//
// 用途：验证「AI 读取图片」是否把 image_url 真正发给模型，以及 question_generate 执行过程是否实时可见。
import http from 'node:http'

export const MOCK_IMAGE_TEXT = '我看过了：这是一张陶土橙色背景、中间一个白色 V 的卡片图。'
export const MOCK_GENERATE_TEXT = '已生成 2 道二次函数题目并入库。下一步建议：用 paper_add_questions 加入试卷。'

export const GENERATE_STEM_A = '[b]二次函数顶点[/b]：函数 [math]y=x^2-4x+3[/math] 的顶点坐标是？'
export const GENERATE_STEM_B = '[b]开口方向[/b]：函数 [math]y=-2x^2+1[/math] 的图像开口向？'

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
    id: 'chatcmpl-mock-d27',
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
                id: 'call_d27_' + ++callSeq,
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

function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (!message || message.role !== 'user') continue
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

function generateJson() {
  const items = [
    {
      type: 'single',
      subject: '数学',
      stem: GENERATE_STEM_A,
      options: [
        { id: 'A', content: '(2, -1)' },
        { id: 'B', content: '(2, 1)' },
        { id: 'C', content: '(-2, -1)' },
        { id: 'D', content: '(-2, 1)' },
      ],
      answer: 'A',
      analysis: '配方得 y=(x-2)^2-1，顶点为 (2, -1)。',
      score: 5,
      difficulty: 2,
      tags: ['二次函数'],
    },
    {
      type: 'single',
      subject: '数学',
      stem: GENERATE_STEM_B,
      options: [
        { id: 'A', content: '上' },
        { id: 'B', content: '下' },
        { id: 'C', content: '左' },
        { id: 'D', content: '右' },
      ],
      answer: 'B',
      analysis: '二次项系数 -2 小于 0，开口向下。',
      score: 5,
      difficulty: 1,
      tags: ['二次函数'],
    },
  ]
  return JSON.stringify(items)
}

export async function startMockD27(options) {
  const opts = options || {}
  const host = opts.host || '127.0.0.1'
  const requests = []
  const state = { imageNodeId: opts.imageNodeId || null, questionIds: [] }
  const server = http.createServer(function (req, res) {
    const pathname = new URL(req.url || '/', 'http://' + host).pathname
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS)
      res.end()
      return
    }
    if (req.method !== 'POST' || pathname.slice(-'/chat/completions'.length) !== '/chat/completions') {
      writeJson(res, 404, { error: { message: 'mock 未实现：' + String(req.method) + ' ' + pathname } })
      return
    }
    readBody(req)
      .then(async function (body) {
        requests.push({ at: new Date().toISOString(), body: body })
        const messages = Array.isArray(body.messages) ? body.messages : []
        const firstText =
          messages[0] && typeof messages[0].content === 'string' ? messages[0].content : ''
        const model = body && body.model ? body.model : 'mock-model'

        // 3) question_generate 内部命题调用：慢速流式返回 JSON，便于观察过程文本增长
        if (firstText.indexOf('命题器') >= 0) {
          res.writeHead(200, SSE_HEADERS)
          await streamText(res, model, generateJson(), 6, 380)
          return
        }

        // 设置页测试连接 / 非流式请求
        if (body.stream !== true) {
          writeJson(res, 200, {
            id: 'chatcmpl-mock-d27',
            object: 'chat.completion',
            created: nowSec(),
            model: model,
            choices: [{ index: 0, message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }],
          })
          return
        }

        res.writeHead(200, SSE_HEADERS)
        const userText = lastUserText(messages)

        if (userText.indexOf('看图') >= 0 || userText.indexOf('这张图') >= 0) {
          const read = executed(messages, 'fs_read')
          if (!read) {
            toolCallChunks(res, model, [{ name: 'fs_read', args: { id: state.imageNodeId } }])
            return
          }
          await streamText(res, model, MOCK_IMAGE_TEXT, 3, 60)
          return
        }

        if (userText.indexOf('命题') >= 0 || userText.indexOf('出卷') >= 0 || userText.indexOf('卷子') >= 0) {
          const generated = executed(messages, 'question_generate')
          if (!generated) {
            toolCallChunks(res, model, [
              {
                name: 'question_generate',
                args: { subject: '数学', topic: '二次函数图像与性质', count: 2, types: ['single'], difficulty: 2 },
              },
            ])
            return
          }
          if (generated.result && generated.result.ok && generated.result.data) {
            const ids = Array.isArray(generated.result.data.questions)
              ? generated.result.data.questions.map(function (q) {
                  return q && q.id
                })
              : []
            state.questionIds = ids.filter(Boolean)
          }
          await streamText(res, model, MOCK_GENERATE_TEXT, 3, 60)
          return
        }

        await streamText(res, model, '好的，我在。', 2, 30)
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
    state: state,
    setImageNodeId: function (id) {
      state.imageNodeId = id
    },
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
