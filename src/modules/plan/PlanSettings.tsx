import { Database, SlidersHorizontal } from 'lucide-react';
import { StudySettingsSection } from '@/modules/settings/StudySettingsSection';
import { BackupSection } from '@/modules/settings/SettingsPage';

/** 设置与备份：规划模式 / 工作日节假日 / 自定义日期 + 本机数据导出导入。 */
export function PlanSettings() {
  return (
    <div className="space-y-5" data-plan-settings-view>
      <div className="min-w-0">
        <h2 className="font-serif text-xl font-semibold text-ink">设置与备份</h2>
        <p className="mt-1 text-xs leading-relaxed text-muted">
          规划模式决定一次只推荐一件事还是多项并进；工作日 / 节假日决定每天的分区固定额度。所有数据只保存在本机浏览器，换设备前请先导出备份。
        </p>
      </div>
      <div className="flex items-center gap-2 text-xs font-semibold text-ink">
        <SlidersHorizontal size={14} className="text-accent" /> 规划与时间规则
      </div>
      <StudySettingsSection embedded />
      <div className="flex items-center gap-2 pt-1 text-xs font-semibold text-ink">
        <Database size={14} className="text-accent" /> 数据与备份
      </div>
      <BackupSection />
    </div>
  );
}
