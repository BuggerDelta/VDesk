import { createHashRouter, Navigate } from 'react-router-dom'
import { App } from '@/app/App'
import { RouteErrorPage } from '@/app/CrashFallback'
import { VDeskPage } from '@/modules/vdesk/VDeskPage'
import { ResourcePage } from '@/modules/resource/ResourcePage'
import { PaperPage } from '@/modules/paper/PaperPage'
import { BankPage } from '@/modules/bank/BankPage'
import { PaperEditorPage } from '@/modules/paper/PaperEditorPage'
import { AnswerPage } from '@/modules/paper/AnswerPage'
import { ResultPage } from '@/modules/paper/ResultPage'
import { PrintPaperPage } from '@/modules/paper/PrintPaperPage'
import { WrongPage } from '@/modules/wrongbook/WrongPage'
import { NotePage } from '@/modules/note/NotePage'
import { AssistantPage } from '@/modules/assistant/AssistantPage'
import { SettingsPage } from '@/modules/settings/SettingsPage'
import { PlanPage } from '@/modules/plan/PlanPage'
import { GoalsPage } from '@/modules/goals/GoalsPage'

/** 仅开发环境：供 E2E 验证错误兜底页（生产构建会被 import.meta.env.DEV 摇树移除） */
function CrashProbe(): never {
  throw new Error('E2E：故意触发的渲染错误')
}

export const router = createHashRouter([
  {
    path: '/',
    element: <App />,
    errorElement: <RouteErrorPage />,
    children: [
      { index: true, element: <VDeskPage /> },
      { path: 'plan', element: <PlanPage /> },
      { path: 'goals', element: <GoalsPage /> },
      { path: 'resource', element: <ResourcePage /> },
      { path: 'paper', element: <PaperPage /> },
      { path: 'paper/:id', element: <PaperEditorPage /> },
      { path: 'paper/:id/answer', element: <AnswerPage /> },
      { path: 'paper/:id/result/:attemptId', element: <ResultPage /> },
      { path: 'paper/:id/print', element: <PrintPaperPage /> },
      { path: 'bank', element: <BankPage /> },
      { path: 'bank/:id', element: <BankPage /> },
      { path: 'wrong', element: <WrongPage /> },
      { path: 'note', element: <NotePage /> },
      { path: 'note/:id', element: <NotePage /> },
      { path: 'assistant', element: <AssistantPage /> },
      { path: 'settings', element: <SettingsPage /> },
      ...(import.meta.env.DEV ? [{ path: '__error-test', element: <CrashProbe /> }] : []),
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
])
