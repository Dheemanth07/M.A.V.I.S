import React, { useMemo, useState } from 'react';
import type { AlertItem } from '../../shared/types';
import { updateAlertStatus } from '../../shared/services/api';
import { useToast } from '../../shared/context/ToastContext';
import { useAuth } from '../auth/context/AuthContext';
import { EmergencyDispatchModal } from './EmergencyDispatchModal';
import {
    Bell,
    CheckCircle2,
    AlertTriangle,
    AlertCircle,
    ShieldAlert,
    Clock,
    Eye,
    Phone,
    MessageSquare,
    ChevronDown,
    ChevronRight,
    Wrench,
    Activity,
} from 'lucide-react';

interface AlertCenterProps {
    alerts: AlertItem[];
    onRefresh: () => void;
}

type AlertTab = 'clinical' | 'maintenance' | 'acknowledged';

const isMaintenanceAlert = (alert: AlertItem): boolean => {
    const t = (alert.type || '').toLowerCase();
    const m = (alert.metric || '').toLowerCase();
    return (
        t.includes('battery') ||
        t.includes('collar') ||
        t.includes('fault') ||
        m === 'battery' ||
        m === 'sensorstatus'
    );
};

const getAnimalInfo = (alert: AlertItem): { key: string; name: string; subtitle: string } => {
    if (alert.animalId && typeof alert.animalId === 'object') {
        const sub = [alert.animalId.species, alert.animalId.breed].filter(Boolean).join(' • ');
        return {
            key: alert.animalId._id || alert.animalId.name || 'unknown',
            name: alert.animalId.name || 'Subject',
            subtitle: sub,
        };
    }
    const idStr = typeof alert.animalId === 'string' ? alert.animalId : 'unknown';
    return { key: idStr, name: idStr, subtitle: '' };
};

const formatRelativeTime = (iso?: string): string => {
    if (!iso) return 'just now';
    const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (diffSec < 60) return `${diffSec}s ago`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    return `${Math.floor(diffHr / 24)}d ago`;
};

interface GroupedAnimalAlert {
    key: string;
    animalName: string;
    subtitle: string;
    highestSeverity: 'critical' | 'warning';
    totalOccurrences: number;
    latestTimestamp: string;
    items: AlertItem[];
}

const groupAlertsByAnimal = (list: AlertItem[]): GroupedAnimalAlert[] => {
    const map = new Map<string, GroupedAnimalAlert>();
    for (const alert of list) {
        if (!alert) continue;
        const { key, name, subtitle } = getAnimalInfo(alert);
        const isCritical = alert.severity === 'critical' || alert.type === 'ANOMALY';
        const ts = alert.lastSeenAt || alert.createdAt || new Date().toISOString();
        const count = Math.max(1, alert.occurrenceCount || 1);

        const existing = map.get(key);
        if (existing) {
            existing.items.push(alert);
            existing.totalOccurrences += count;
            if (isCritical) existing.highestSeverity = 'critical';
            if (new Date(ts).getTime() > new Date(existing.latestTimestamp).getTime()) {
                existing.latestTimestamp = ts;
            }
        } else {
            map.set(key, {
                key,
                animalName: name,
                subtitle,
                highestSeverity: isCritical ? 'critical' : 'warning',
                totalOccurrences: count,
                latestTimestamp: ts,
                items: [alert],
            });
        }
    }

    return Array.from(map.values()).sort((a, b) => {
        if (a.highestSeverity !== b.highestSeverity) {
            return a.highestSeverity === 'critical' ? -1 : 1;
        }
        return new Date(b.latestTimestamp).getTime() - new Date(a.latestTimestamp).getTime();
    });
};

export const AlertCenter: React.FC<AlertCenterProps> = ({ alerts, onRefresh }) => {
    const { showToast } = useToast();
    const { user } = useAuth();
    const [activeTab, setActiveTab] = useState<AlertTab>('clinical');
    const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
    const [busyId, setBusyId] = useState<string | null>(null);
    const [dispatchModal, setDispatchModal] = useState<{ mode: 'sms' | 'call'; animalName: string; alertMessage: string } | null>(null);

    const { clinicalGroups, maintenanceGroups, acknowledgedGroups, criticalCount, warningCount, maintenanceCount } =
        useMemo(() => {
            const safeAlerts = (alerts || []).filter(Boolean);
            const active = safeAlerts.filter(a => a.status === 'active');
            const acked = safeAlerts.filter(a => a.status === 'acknowledged');
            const clinical = active.filter(a => !isMaintenanceAlert(a));
            const maint = active.filter(a => isMaintenanceAlert(a));

            return {
                clinicalGroups: groupAlertsByAnimal(clinical),
                maintenanceGroups: groupAlertsByAnimal(maint),
                acknowledgedGroups: groupAlertsByAnimal(acked),
                criticalCount: clinical.filter(a => a.severity === 'critical' || a.type === 'ANOMALY').length,
                warningCount: clinical.filter(a => a.severity !== 'critical' && a.type !== 'ANOMALY').length,
                maintenanceCount: maint.length,
            };
        }, [alerts]);

    const toggleExpand = (key: string) => {
        setExpandedGroups(prev => ({ ...prev, [key]: !prev[key] }));
    };

    const handleAcknowledge = async (id: string) => {
        setBusyId(id);
        try {
            await updateAlertStatus(id, 'acknowledged');
            showToast('Alert acknowledged — moved to Under Review.', 'info');
            onRefresh();
        } catch (err) {
            console.error('Failed to acknowledge alert:', err);
            showToast('Failed to acknowledge alert.', 'error');
        } finally {
            setBusyId(null);
        }
    };

    const handleResolve = async (id: string) => {
        setBusyId(id);
        try {
            await updateAlertStatus(id, 'resolved');
            showToast('Alert marked resolved.', 'success');
            onRefresh();
        } catch (err) {
            console.error('Failed to resolve alert:', err);
            showToast('Failed to resolve alert.', 'error');
        } finally {
            setBusyId(null);
        }
    };

    const handleBulkStatus = async (groupKey: string, items: AlertItem[], status: 'acknowledged' | 'resolved') => {
        setBusyId(groupKey);
        try {
            await Promise.all(items.map(item => updateAlertStatus(item._id, status)));
            showToast(
                status === 'acknowledged'
                    ? `${items.length} alert(s) acknowledged — moved to Under Review.`
                    : `${items.length} alert(s) marked resolved.`,
                status === 'acknowledged' ? 'info' : 'success'
            );
            onRefresh();
        } catch (err) {
            console.error(`Failed to bulk ${status} alerts:`, err);
            showToast(`Failed to update alerts.`, 'error');
        } finally {
            setBusyId(null);
        }
    };

    const currentGroups =
        activeTab === 'clinical'
            ? clinicalGroups
            : activeTab === 'maintenance'
            ? maintenanceGroups
            : acknowledgedGroups;

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="bento-card p-6 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4 bg-white">
                <div className="flex items-center gap-3">
                    <div className="p-3 rounded-2xl bg-rose-50 text-rose-600 border border-rose-100">
                        <Bell className="h-6 w-6" />
                    </div>
                    <div>
                        <h2 className="text-xl font-bold tracking-tight text-slate-900 m-0">Live &amp; Deduplicated Alerts</h2>
                        <p className="text-xs text-slate-500 font-normal m-0">
                            Grouped by subject with live repeat counters — no duplicate flooding
                        </p>
                    </div>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                    <div className="text-xs text-rose-700 bg-rose-50 px-3 py-1.5 rounded-xl border border-rose-200 font-semibold">
                        Critical: <span className="font-bold">{criticalCount}</span>
                    </div>
                    <div className="text-xs text-amber-700 bg-amber-50 px-3 py-1.5 rounded-xl border border-amber-200 font-semibold">
                        Warning: <span className="font-bold">{warningCount}</span>
                    </div>
                    <div className="text-xs text-slate-700 bg-slate-50 px-3 py-1.5 rounded-xl border border-slate-200 font-semibold">
                        Maintenance: <span className="font-bold">{maintenanceCount}</span>
                    </div>
                    <div className="text-xs text-blue-700 bg-blue-50 px-3 py-1.5 rounded-xl border border-blue-200 font-semibold">
                        Under Review: <span className="font-bold">{acknowledgedGroups.reduce((s, g) => s + g.items.length, 0)}</span>
                    </div>
                </div>
            </div>

            {/* Category Tabs */}
            <div className="flex items-center gap-2 flex-wrap">
                <button
                    type="button"
                    onClick={() => setActiveTab('clinical')}
                    className={`h-9 px-4 rounded-full text-xs font-semibold flex items-center gap-2 border transition cursor-pointer ${
                        activeTab === 'clinical'
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    }`}
                >
                    <Activity className="h-3.5 w-3.5" />
                    <span>Clinical ({clinicalGroups.length} subject{clinicalGroups.length === 1 ? '' : 's'})</span>
                </button>
                <button
                    type="button"
                    onClick={() => setActiveTab('maintenance')}
                    className={`h-9 px-4 rounded-full text-xs font-semibold flex items-center gap-2 border transition cursor-pointer ${
                        activeTab === 'maintenance'
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    }`}
                >
                    <Wrench className="h-3.5 w-3.5" />
                    <span>Maintenance ({maintenanceGroups.length})</span>
                </button>
                <button
                    type="button"
                    onClick={() => setActiveTab('acknowledged')}
                    className={`h-9 px-4 rounded-full text-xs font-semibold flex items-center gap-2 border transition cursor-pointer ${
                        activeTab === 'acknowledged'
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    }`}
                >
                    <Clock className="h-3.5 w-3.5" />
                    <span>Under Review ({acknowledgedGroups.length})</span>
                </button>
            </div>

            {/* Grouped Animal Cards */}
            <div className="space-y-3">
                {currentGroups.length === 0 ? (
                    <div className="bento-card p-12 text-center text-slate-500 bg-white">
                        <ShieldAlert className="h-10 w-10 text-slate-400 mx-auto mb-3" />
                        <p className="text-sm font-semibold text-slate-800 m-0">
                            {activeTab === 'clinical'
                                ? 'No active clinical alerts.'
                                : activeTab === 'maintenance'
                                ? 'No collar maintenance or battery alerts.'
                                : 'No alerts currently under review.'}
                        </p>
                        <p className="text-xs text-slate-500 mt-1 font-normal">
                            All monitored subjects in this category are clear.
                        </p>
                    </div>
                ) : (
                    currentGroups.map((group) => {
                        const isCritical = group.highestSeverity === 'critical';
                        const isAckTab = activeTab === 'acknowledged';
                        const isExpanded = Boolean(expandedGroups[group.key]);
                        const uniqueTypes = Array.from(new Set(group.items.map(i => i.type || 'ALERT')));
                        const leadAlert = group.items[0];
                        const isBusy = busyId === group.key;

                        return (
                            <div
                                key={`${activeTab}-${group.key}`}
                                className={`bento-card overflow-hidden border-l-4 ${
                                    isAckTab
                                        ? 'border-l-blue-400 bg-blue-50/20'
                                        : isCritical
                                        ? 'border-l-rose-500 bg-rose-50/30'
                                        : 'border-l-amber-500 bg-amber-50/30'
                                }`}
                            >
                                {/* Group Header */}
                                <div className="p-5 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
                                    <button
                                        type="button"
                                        onClick={() => toggleExpand(group.key)}
                                        className="flex items-start gap-3.5 text-left cursor-pointer flex-1 min-w-0"
                                    >
                                        <div
                                            className={`p-2.5 rounded-xl shrink-0 mt-0.5 ${
                                                isAckTab
                                                    ? 'bg-blue-100 text-blue-600'
                                                    : isCritical
                                                    ? 'bg-rose-100 text-rose-600'
                                                    : 'bg-amber-100 text-amber-600'
                                            }`}
                                        >
                                            {isAckTab ? (
                                                <Clock className="h-5 w-5" />
                                            ) : isCritical ? (
                                                <AlertCircle className="h-5 w-5" />
                                            ) : (
                                                <AlertTriangle className="h-5 w-5" />
                                            )}
                                        </div>
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-2 flex-wrap mb-1">
                                                <span className="text-sm font-bold text-slate-900">{group.animalName}</span>
                                                {group.subtitle && (
                                                    <span className="text-[11px] text-slate-500 font-medium">{group.subtitle}</span>
                                                )}
                                                <span
                                                    className={`text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full border ${
                                                        isAckTab
                                                            ? 'bg-blue-100 text-blue-700 border-blue-200'
                                                            : isCritical
                                                            ? 'bg-rose-100 text-rose-700 border-rose-200'
                                                            : 'bg-amber-100 text-amber-700 border-amber-200'
                                                    }`}
                                                >
                                                    {isAckTab ? 'UNDER REVIEW' : group.highestSeverity}
                                                </span>
                                                {group.totalOccurrences > 1 && (
                                                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-900 text-white">
                                                        ×{group.totalOccurrences}
                                                    </span>
                                                )}
                                                <span className="text-xs text-slate-400">
                                                    • Updated {formatRelativeTime(group.latestTimestamp)}
                                                </span>
                                            </div>
                                            <div className="flex items-center gap-1.5 flex-wrap mt-1">
                                                {uniqueTypes.slice(0, 5).map(t => (
                                                    <span
                                                        key={t}
                                                        className="text-[10px] uppercase font-semibold tracking-wider px-2 py-0.5 rounded-full bg-white text-slate-700 border border-slate-200"
                                                    >
                                                        {t}
                                                    </span>
                                                ))}
                                                {uniqueTypes.length > 5 && (
                                                    <span className="text-[10px] text-slate-500 font-semibold">
                                                        +{uniqueTypes.length - 5} more
                                                    </span>
                                                )}
                                                <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 ml-1">
                                                    {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                                                    {group.items.length} condition{group.items.length === 1 ? '' : 's'}
                                                </span>
                                            </div>
                                        </div>
                                    </button>

                                    {/* Group Actions */}
                                    <div className="flex items-center gap-2 shrink-0 flex-wrap w-full lg:w-auto justify-end">
                                        {isCritical && !isAckTab && user?.vetContact && leadAlert && (
                                            <div className="flex items-center gap-1.5 bg-white p-1 rounded-full border border-slate-200">
                                                <button
                                                    type="button"
                                                    onClick={() =>
                                                        setDispatchModal({
                                                            mode: 'sms',
                                                            animalName: group.animalName,
                                                            alertMessage: group.items.map(i => i.message).join(' | '),
                                                        })
                                                    }
                                                    className="h-8 px-3 rounded-full bg-slate-50 hover:bg-teal-50 text-slate-700 hover:text-teal-800 text-xs font-semibold flex items-center gap-1.5 border border-slate-200 cursor-pointer"
                                                >
                                                    <MessageSquare className="h-3.5 w-3.5" />
                                                    <span>Draft SMS</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() =>
                                                        setDispatchModal({
                                                            mode: 'call',
                                                            animalName: group.animalName,
                                                            alertMessage: group.items.map(i => i.message).join(' | '),
                                                        })
                                                    }
                                                    className="h-8 px-3 rounded-full bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold flex items-center gap-1.5 border border-rose-200 cursor-pointer"
                                                >
                                                    <Phone className="h-3.5 w-3.5" />
                                                    <span>Call Vet</span>
                                                </button>
                                            </div>
                                        )}
                                        {!isAckTab && (
                                            <button
                                                type="button"
                                                disabled={isBusy}
                                                onClick={() => handleBulkStatus(group.key, group.items, 'acknowledged')}
                                                className="h-9 px-4 rounded-full bg-slate-100 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-slate-700 text-xs font-semibold flex items-center gap-1.5 border border-slate-200 cursor-pointer whitespace-nowrap disabled:opacity-50"
                                            >
                                                <Eye className="h-3.5 w-3.5" />
                                                <span>{group.items.length > 1 ? 'Acknowledge All' : 'Acknowledge'}</span>
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            disabled={isBusy}
                                            onClick={() => handleBulkStatus(group.key, group.items, 'resolved')}
                                            className="h-9 px-4 rounded-full bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold flex items-center gap-1.5 border border-emerald-200 cursor-pointer whitespace-nowrap disabled:opacity-50"
                                        >
                                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                                            <span>{group.items.length > 1 ? 'Resolve All' : 'Mark Resolved'}</span>
                                        </button>
                                    </div>
                                </div>

                                {/* Expandable Incident Rows */}
                                {isExpanded && (
                                    <div className="border-t border-slate-200/70 bg-white/80 divide-y divide-slate-100">
                                        {group.items.slice(0, 50).map((item) => {
                                            const itemCritical = item.severity === 'critical' || item.type === 'ANOMALY';
                                            return (
                                                <div
                                                    key={item._id}
                                                    className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                                                >
                                                    <div className="min-w-0">
                                                        <div className="flex items-center gap-2 flex-wrap">
                                                            <span
                                                                className={`text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full border ${
                                                                    itemCritical
                                                                        ? 'bg-rose-50 text-rose-700 border-rose-200'
                                                                        : 'bg-amber-50 text-amber-700 border-amber-200'
                                                                }`}
                                                            >
                                                                {item.type}
                                                            </span>
                                                            {typeof item.value === 'number' && (
                                                                <span className="text-[11px] font-mono text-slate-600">
                                                                    curr: {item.value}
                                                                    {typeof item.peakValue === 'number' && item.peakValue !== item.value
                                                                        ? ` (peak: ${item.peakValue})`
                                                                        : ''}
                                                                </span>
                                                            )}
                                                            {(item.occurrenceCount || 1) > 1 && (
                                                                <span className="text-[10px] font-semibold text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded-md">
                                                                    ×{item.occurrenceCount}
                                                                </span>
                                                            )}
                                                            <span className="text-[11px] text-slate-400">
                                                                {formatRelativeTime(item.lastSeenAt || item.createdAt)}
                                                            </span>
                                                        </div>
                                                        <p className="text-xs text-slate-700 m-0 mt-1">{item.message}</p>
                                                    </div>
                                                    <div className="flex items-center gap-2 shrink-0">
                                                        {item.status === 'active' && (
                                                            <button
                                                                type="button"
                                                                disabled={busyId === item._id}
                                                                onClick={() => handleAcknowledge(item._id)}
                                                                className="h-7 px-3 rounded-full bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 text-[11px] font-semibold border border-slate-200 cursor-pointer disabled:opacity-50"
                                                            >
                                                                Ack
                                                            </button>
                                                        )}
                                                        <button
                                                            type="button"
                                                            disabled={busyId === item._id}
                                                            onClick={() => handleResolve(item._id)}
                                                            className="h-7 px-3 rounded-full bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-[11px] font-semibold border border-emerald-200 cursor-pointer disabled:opacity-50"
                                                        >
                                                            Resolve
                                                        </button>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        );
                    })
                )}
            </div>

            {dispatchModal && user?.vetContact && (
                <EmergencyDispatchModal
                    mode={dispatchModal.mode}
                    animalName={dispatchModal.animalName}
                    alertMessage={dispatchModal.alertMessage}
                    vetContact={user.vetContact}
                    onClose={() => setDispatchModal(null)}
                />
            )}
        </div>
    );
};
