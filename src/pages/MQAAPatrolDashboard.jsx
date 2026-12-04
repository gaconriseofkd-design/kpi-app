import { useState, useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "../lib/supabaseClient";
import ExcelJS from "exceljs";
import { saveAs } from "file-saver";
import { saveExcelJS } from "../lib/fileExport";
import { usePatrolTarget } from "../utils/mqaaSettings";
import {
    LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer,
    BarChart, Bar, Cell
} from "recharts";

// Helper to normalize legacy section names to official names
function normalizeSectionKey(sec) {
    if (!sec) return "Unknown";
    const s = sec.trim();
    if (s === "Raw_Material_Warehouse" || s === "Finished_Goods_Warehouse" || s === "Raw Material & FGs Warehouse") {
        return "Raw Material & FGs Warehouse";
    }
    if (s === "Prefitting" || s === "Saw Cutting (Pre-fitting)") return "Saw Cutting (Pre-fitting)";
    if (s === "Molding" || s === "Moulding (Hot-Press)") return "Moulding (Hot-Press)";
    if (s === "Leanline_DC" || s === "Lean line DC") return "Lean line DC";
    if (s === "Leanline_Molded" || s === "Lean line Molded") return "Lean line Molded";
    if (s === "Stockfit" || s === "Stockfit line" || s === "Stockfit_line") return "Stockfit line";
    if (s === "Cutting_Die_Warehouse" || s === "Cutting Die and Board Managemen") return "Cutting Die and Board Managemen";
    if (s === "Logo_Warehouse" || s === "Logo WIP Inventory Management") return "Logo WIP Inventory Management";
    if (s === "Laboratory") return "Laboratory";
    return s;
}

export default function MQAAPatrolDashboard() {
    const navigate = useNavigate();
    const { targetScore } = usePatrolTarget();
    const [selectedDates, setSelectedDates] = useState([new Date().toISOString().split("T")[0]]);
    const [selectedAuditorId, setSelectedAuditorId] = useState("");
    const [availableAuditors, setAvailableAuditors] = useState([]);
    const [summaryData, setSummaryData] = useState({});
    const [historyData, setHistoryData] = useState([]);
    const [loading, setLoading] = useState(false);
    const [view, setView] = useState("table"); // 'table' or 'chart'

    // Dynamic Sections
    const [sections, setSections] = useState([]);
    const SECTION_MAP = useMemo(() => {
        const map = {};
        sections.forEach(s => map[s.id] = s.name || s.id);
        return map;
    }, [sections]);
    const SECTION_IDS = useMemo(() => sections.map(s => s.id), [sections]);

    useEffect(() => {
        const loadAll = async () => {
            await fetchSections();
            await fetchAvailableAuditors();
        }
        loadAll();
    }, []);

    useEffect(() => {
        fetchData();
    }, [selectedDates, selectedAuditorId]);

    const fetchAvailableAuditors = async () => {
        const { data } = await supabase
            .from("mqaa_patrol_auditors")
            .select("id, name");

        if (data) {
            setAvailableAuditors(data.map(a => ({ auditor_id: a.id, auditor_name: a.name })));
        }
    };

    const fetchSections = async () => {
        const { data } = await supabase.from("mqaa_patrol_sections").select("*").order("sort_order", { ascending: true });
        if (data) {
            const valid = data.filter(s => !s.id.startsWith("_"));
            setSections(valid);
        }
    };

    const fetchData = async () => {
        if (selectedDates.length === 0) {
            setSummaryData({});
            return;
        }
        setLoading(true);
        try {
            let query = supabase
                .from("mqaa_patrol_logs")
                .select("section, overall_performance, total_score, total_level, auditor_name, auditor_id, id, evaluation_data, date")
                .neq("auditor_id", "RE_AUDIT")
                .in("date", selectedDates);

            if (selectedAuditorId) {
                query = query.eq("auditor_id", selectedAuditorId);
            }

            const { data: dayData, error: dayError } = await query;

            if (dayError) throw dayError;

            const grouped = {};
            dayData.forEach(row => {
                const hasDetails = row.evaluation_data && Array.isArray(row.evaluation_data) && row.evaluation_data.length > 0;
                if (!hasDetails) return;

                const normalizedSec = normalizeSectionKey(row.section);
                if (!grouped[normalizedSec]) grouped[normalizedSec] = [];
                grouped[normalizedSec].push(row);
            });

            const summary = {};
            Object.keys(grouped).forEach(sectionId => {
                const logs = grouped[sectionId];
                if (logs.length === 1 && !selectedAuditorId) {
                    summary[sectionId] = logs[0];
                } else {
                    const avgScore = logs.reduce((sum, l) => sum + (Number(l.total_score) || 0), 0) / logs.length;
                    const avgLevel = logs.reduce((sum, l) => sum + (Number(l.total_level) || 0), 0) / logs.length;
                    const avgPerf = avgScore > 0 ? (avgLevel / avgScore) * 100 : 0;

                    summary[sectionId] = {
                        ...logs[logs.length - 1], // Metadata from newest
                        total_score: avgScore.toFixed(1),
                        total_level: avgLevel.toFixed(1),
                        overall_performance: avgPerf.toFixed(0),
                        auditor_name: [...new Set(logs.map(l => l.auditor_name))].join(", "),
                        auditor_id: [...new Set(logs.map(l => l.auditor_id))].join(", "),
                        is_average: true,
                        logs: logs, // Save list for detail export
                        date_info: [...new Set(logs.map(l => l.date))].sort().join(", ")
                    };
                }
            });
            setSummaryData(summary);

            let histQuery = supabase
                .from("mqaa_patrol_logs")
                .select("date, section, overall_performance, evaluation_data")
                .neq("auditor_id", "RE_AUDIT")
                .order("date", { ascending: true });
            
            if (selectedAuditorId) {
                histQuery = histQuery.eq("auditor_id", selectedAuditorId);
            }

            const { data: histData, error: histError } = await histQuery;

            if (histError) throw histError;

            const dates = [...new Set(histData.map(d => d.date))].slice(-15);
            const trend = dates.map(date => {
                const dayPoints = { name: date };
                sections.forEach(s => {
                    const matches = histData.filter(d => {
                        const hasDetails = d.evaluation_data && Array.isArray(d.evaluation_data) && d.evaluation_data.filter(item => !item.is_header && !item.isHeader).length > 0;
                        return d.date === date && d.section === s.id && hasDetails;
                    });
                    if (matches.length > 0) {
                        const avg = matches.reduce((sum, m) => sum + (Number(m.overall_performance) || 0), 0) / matches.length;
                        dayPoints[s.name] = avg.toFixed(0);
                    }
                });
                return dayPoints;
            });
            setHistoryData(trend);

        } catch (error) {
            console.error("Error fetching dashboard data:", error);
        } finally {
            setLoading(false);
        }
    };

    const overallTotals = useMemo(() => {
        let level = 0;
        let score = 0;
        let count = 0;
        SECTION_IDS.forEach(id => {
            if (summaryData[id]) {
                level += Number(summaryData[id].total_level) || 0;
                score += Number(summaryData[id].total_score) || 0;
                count++;
            }
        });
        const performance = score > 0 ? ((level / score) * 100).toFixed(0) : 0;
        return { level: level.toFixed(1), score: score.toFixed(1), performance };
    }, [summaryData, SECTION_IDS]);

    const topSectionData = useMemo(() => {
        return SECTION_IDS
            .map(id => ({
                name: SECTION_MAP[id],
                score: summaryData[id]?.overall_performance || 0
            }))
            .sort((a, b) => b.score - a.score);
    }, [summaryData, SECTION_IDS, SECTION_MAP]);

    const exportToExcel = async () => {
        const workbook = new ExcelJS.Workbook();
        const worksheet = workbook.addWorksheet("MQAA Summary");

        worksheet.getColumn(1).width = 45;
        worksheet.getColumn(2).width = 15;
        worksheet.getColumn(3).width = 15;
        worksheet.getColumn(4).width = 25;

        const titleRow = worksheet.addRow(["PHIẾU TỔNG KẾT MQAA - INSOLE PRODUCTION"]);
        titleRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '4F46E5' } };
        titleRow.getCell(1).font = { color: { argb: 'FFFFFF' }, bold: true, size: 14 };
        titleRow.getCell(1).alignment = { horizontal: 'center' };
        worksheet.mergeCells(`A${titleRow.number}:D${titleRow.number}`);

        const subTitleRow = worksheet.addRow(["(tổng hợp theo ID và theo ngày)"]);
        subTitleRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'DC2626' } };
        subTitleRow.getCell(1).font = { color: { argb: 'FFFFFF' }, bold: true, size: 9 };
        subTitleRow.getCell(1).alignment = { horizontal: 'center' };
        worksheet.mergeCells(`A${subTitleRow.number}:D${subTitleRow.number}`);

        const allNames = [];
        const allIds = [];
        SECTION_IDS.forEach(id => {
            if (summaryData[id]) {
                summaryData[id].auditor_name?.split(", ").forEach(n => allNames.push(n));
                summaryData[id].auditor_id?.split(", ").forEach(i => allIds.push(i));
            }
        });
        const auditors = [...new Set(allNames)].join(", ") || "***";
        const auditorIds = [...new Set(allIds)].join(", ") || "***";

        worksheet.addRow(["Auditor:", auditors]);
        worksheet.addRow(["ID:", auditorIds]);
        worksheet.addRow(["Date of Audit:", selectedDates.sort().join(", ")]);
        worksheet.addRow(["Production:", "Insole"]);

        // Header for subsections
        const headerRow = worksheet.addRow(["Section", "Score", "Level", "Section Performance"]);
        headerRow.font = { bold: true, color: { argb: 'EF4444' } };
        headerRow.eachCell(c => {
            c.alignment = { horizontal: 'center' };
            c.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
        });

        SECTION_IDS.forEach(id => {
            const data = summaryData[id];
            const row = worksheet.addRow([
                SECTION_MAP[id],
                data ? data.total_score : 0,
                data ? data.total_level : 0,
                data ? (Number(data.overall_performance) / 100) : 0
            ]);

            row.eachCell((c, colNumber) => {
                c.alignment = { horizontal: colNumber === 1 ? 'left' : 'center' };
                c.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
                if (data) {
                    c.font = { color: { argb: 'EF4444' }, bold: true };
                } else {
                    c.font = { color: { argb: 'CBD5E1' } };
                }
            });
            row.getCell(4).numFmt = '0%';
        });

        const summaryRow = worksheet.addRow(["Overall Insole Performance:", overallTotals.score, overallTotals.level, Number(overallTotals.performance) / 100]);
        summaryRow.eachCell(c => {
            c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FDE68A' } };
            c.font = { bold: true, size: 12, color: { argb: '92400E' } };
            c.alignment = { horizontal: 'center' };
            c.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
        });
        summaryRow.getCell(1).alignment = { horizontal: 'left' };
        summaryRow.getCell(4).numFmt = '0%';

        // ADD DETAIL SHEETS FOR EACH LOG
        const logsToExport = [];
        SECTION_IDS.forEach(id => {
            const data = summaryData[id];
            if (data) {
                if (data.is_average && data.logs) {
                    data.logs.forEach(log => logsToExport.push(log));
                } else if (data.evaluation_data) {
                    logsToExport.push(data);
                }
            }
        });

        for (const data of logsToExport) {
            const id = data.section;
            if (data.evaluation_data) {
                // Đảm bảo tên sheet không trùng và không chứa ký tự cấm
                let sheetName = `${SECTION_MAP[id]} - ${data.auditor_name}`.substring(0, 31).replace(/[\\\?\*\[\]\/]/g, "");

                // Nếu vẫn trùng tên sheet (do cùng auditor audit 2 lần cùng section), thêm ID bản ghi
                if (workbook.getWorksheet(sheetName)) {
                    sheetName = `${SECTION_MAP[id]} - ${data.id}`.substring(0, 31);
                }

                const detailSheet = workbook.addWorksheet(sheetName);

                detailSheet.getColumn(1).width = 10;
                detailSheet.getColumn(2).width = 60;
                detailSheet.getColumn(3).width = 10;
                detailSheet.getColumn(4).width = 10;
                detailSheet.getColumn(5).width = 20;
                detailSheet.getColumn(6).width = 30;

                const dTitleRow = detailSheet.addRow([`PHIẾU ĐÁNH GIÁ MQAA - SECTION ${SECTION_MAP[id]}`]);
                detailSheet.mergeCells(`A${dTitleRow.number}:F${dTitleRow.number}`);
                const dTitleCell = dTitleRow.getCell(1);
                dTitleCell.font = { bold: true, size: 16, color: { argb: 'FFFFFFFF' } };
                dTitleCell.alignment = { vertical: "middle", horizontal: "center" };
                dTitleCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF4F46E5" } };
                dTitleRow.height = 30;

                detailSheet.addRow([]);
                detailSheet.addRow(["Auditor:", data.auditor_name]);
                detailSheet.addRow(["ID:", data.auditor_id]);
                detailSheet.addRow(["Date of Audit:", data.date || selectedDates.sort().join(", ")]);
                detailSheet.addRow(["Section:", SECTION_MAP[id]]);
                const dPerfRow = detailSheet.addRow(["Overall Performance:", "", Number(data.overall_performance) / 100]);
                dPerfRow.getCell(3).font = { bold: true, color: { argb: "FFEF4444" } };
                dPerfRow.getCell(3).numFmt = '0%';
                detailSheet.addRow([]);

                const { data: dbCriteria } = await supabase.from("mqaa_patrol_criteria").select("no, sub_label").eq("section_id", id);
                const criteriaMap = {};
                (dbCriteria || []).forEach(c => criteriaMap[c.no] = c.sub_label);

                const dHeaderRow = detailSheet.addRow(["No.", "Criteria", "Score", "Level", "Image Link", "Description"]);
                dHeaderRow.font = { bold: true, color: { argb: "FFFFFFFF" } };
                dHeaderRow.eachCell(c => {
                    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F46E5' } };
                    c.alignment = { horizontal: 'center' };
                    c.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
                });

                data.evaluation_data.forEach(item => {
                    const isItemHeader = item.is_header || item.isHeader;
                    const scoreVal = (!isItemHeader && item.score !== null && item.score !== undefined && item.score !== "") ? Number(item.score) : "";
                    const levelVal = (!isItemHeader && item.level !== null && item.level !== undefined && item.level !== "") ? Number(item.level) : "";

                    const englishText = item.sub_label || item.subLabel || criteriaMap[item.no] || "";

                    const imgUrls = Array.isArray(item.image_urls) ? item.image_urls : (item.image_url ? [item.image_url] : []);
                    const primaryImg = imgUrls[0] || "";

                    const r = detailSheet.addRow([
                        item.no,
                        englishText ? {
                            richText: [
                                { text: item.label, font: { bold: !!item.is_header, size: 10, color: { argb: 'FF000000' } } },
                                { text: "\n" + englishText, font: { italic: true, size: 9, color: { argb: 'FF2563EB' } } }
                            ]
                        } : item.label,
                        scoreVal,
                        levelVal,
                        primaryImg ? { text: "Link hình ảnh", hyperlink: primaryImg, tooltip: "Nhấp để mở hình ảnh" } : "",
                        item.description || ""
                    ]);

                    if (isItemHeader) {
                        r.eachCell((c, colNumber) => {
                            c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDBA74' } };
                            if (colNumber !== 2) {
                                c.font = { bold: true };
                            }
                        });
                    }

                    if (primaryImg) {
                        r.getCell(5).font = { color: { argb: 'FF1D4ED8' }, underline: true, bold: true };
                    }

                    r.eachCell(c => {
                        c.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
                        c.alignment = { vertical: 'middle', wrapText: true };
                    });
                    r.getCell(1).alignment = { horizontal: 'center' };
                    r.getCell(3).alignment = { horizontal: 'center' };
                    r.getCell(4).alignment = { horizontal: 'center' };
                    r.getCell(5).alignment = { horizontal: 'center' };
                });

                const dTotalRow = detailSheet.addRow(["", "TOTAL", data.total_score, data.total_level, "", Number(data.overall_performance) / 100]);
                dTotalRow.font = { bold: true };
                dTotalRow.eachCell(c => {
                    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF9C3' } };
                    c.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
                    c.alignment = { horizontal: 'center' };
                });
                dTotalRow.getCell(2).alignment = { horizontal: 'center' };
                dTotalRow.getCell(6).numFmt = '0%';
            }
        }

        const buffer = await workbook.xlsx.writeBuffer();
        saveExcelJS(buffer, `MQAA_Summary_${selectedAuditorId || 'All'}_${selectedDates[0]}${selectedDates.length > 1 ? '_multi' : ''}.xlsx`);
    };

    return (
        <div className="min-h-screen bg-slate-50 p-4 md:p-8 font-sans">
            <div className="max-w-6xl mx-auto space-y-6">

                {/* Header */}
                <div className="flex flex-col md:flex-row justify-between items-center gap-4 bg-white p-6 rounded-2xl shadow-sm border border-slate-100">
                    <div className="flex items-center gap-4">
                        <button onClick={() => navigate("/mqaa-patrol")} className="p-2 hover:bg-slate-100 rounded-full transition-colors">
                            <svg className="w-6 h-6 text-slate-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10 19l-7-7m0 0l7-7m-7 7h18" /></svg>
                        </button>
                        <h1 className="text-2xl font-black text-indigo-900 tracking-tight text-center md:text-left">MQAA DASHBOARD</h1>
                    </div>

                    <div className="flex items-center gap-2 bg-slate-100 p-1.5 rounded-xl">
                        <button onClick={() => setView("table")} className={`px-4 py-2 rounded-lg text-sm font-bold transition-all ${view === 'table' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>
                            Bản Tổng Kết
                        </button>
                        <button onClick={() => setView("chart")} className={`px-4 py-2 rounded-lg text-sm font-bold transition-all ${view === 'chart' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>
                            Biểu Đồ
                        </button>
                        {view === "table" && (
                            <button onClick={exportToExcel} className="px-4 py-2 rounded-lg text-sm font-bold bg-green-600 text-white hover:bg-green-700 shadow-sm flex items-center gap-1 transition-all active:scale-95">
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 16v1a2 2 0 002 2h12a2 2 0 002-2v-1M16 5l-4-4-4 4M12 1v13" /></svg>
                                Xuất Excel
                            </button>
                        )}
                    </div>

                    <div className="flex flex-wrap items-center gap-4">
                        <div className="flex flex-col gap-1">
                            <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest pl-1">Auditor Filter</span>
                            <select
                                value={selectedAuditorId}
                                onChange={(e) => setSelectedAuditorId(e.target.value)}
                                className="bg-slate-100 border-none rounded-xl px-4 py-2 font-bold text-slate-700 focus:ring-2 focus:ring-indigo-500 min-w-[200px]"
                            >
                                <option value="">Tất cả Auditor ID</option>
                                {availableAuditors.map(a => (
                                    <option key={a.auditor_id} value={a.auditor_id}>{a.auditor_id} - {a.auditor_name}</option>
                                ))}
                            </select>
                        </div>

                        <div className="flex flex-col gap-1">
                            <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest pl-1">Audit Dates</span>
                            <div className="flex items-center gap-2">
                                <div className="flex flex-wrap gap-2 max-w-[400px]">
                                    {selectedDates.sort().map(date => (
                                        <div key={date} className="flex items-center gap-1 bg-indigo-100 text-indigo-700 px-3 py-1.5 rounded-lg text-xs font-black">
                                            {date}
                                            <button 
                                                onClick={() => setSelectedDates(selectedDates.filter(d => d !== date))}
                                                className="hover:text-red-500"
                                            >
                                                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" /></svg>
                                            </button>
                                        </div>
                                    ))}
                                    {selectedDates.length === 0 && <span className="text-xs text-slate-400 font-bold py-1.5">No dates selected</span>}
                                </div>
                                <input 
                                    type="date" 
                                    className="bg-slate-100 border-none rounded-xl px-4 py-1.5 font-bold text-slate-700 focus:ring-2 focus:ring-indigo-500"
                                    onChange={(e) => {
                                        if (e.target.value && !selectedDates.includes(e.target.value)) {
                                            setSelectedDates([...selectedDates, e.target.value]);
                                        }
                                    }}
                                />
                            </div>
                        </div>
                    </div>
                </div>

                {view === "table" ? (
                    <div className="bg-white rounded-3xl shadow-xl overflow-hidden border border-slate-200">
                        <div className="bg-indigo-600 p-6 text-center">
                            <h2 className="text-xl font-black text-white uppercase tracking-wider">PHIẾU TỔNG KẾT MQAA - INSOLE PRODUCTION</h2>
                        </div>
                        <div className="bg-red-600 p-2 text-center text-white text-[10px] uppercase font-black tracking-widest">(tổng hợp theo ID và theo ngày)</div>

                        <div className="p-8 overflow-x-auto">
                            <table className="w-full border-collapse border border-slate-200">
                                <tbody>
                                    <tr className="border-b border-slate-100">
                                        <td className="p-4 font-bold text-slate-500">Auditor:</td>
                                        <td colSpan="3" className="p-4 text-slate-900 font-black">
                                            {[...new Set(SECTION_IDS.flatMap(id => summaryData[id]?.auditor_name?.split(", ") || []))].join(", ") || "***"}
                                        </td>
                                    </tr>
                                    <tr className="border-b border-slate-100">
                                        <td className="p-4 font-bold text-slate-500">ID:</td>
                                        <td colSpan="3" className="p-4 text-slate-900 font-black">
                                            {[...new Set(SECTION_IDS.flatMap(id => summaryData[id]?.auditor_id?.split(", ") || []))].join(", ") || "***"}
                                        </td>
                                    </tr>
                                     <tr className="border-b border-slate-100"><td className="p-4 font-bold text-slate-500">Date of Audit:</td><td colSpan="3" className="p-4 text-slate-900 font-black">{selectedDates.sort().join(", ")}</td></tr>
                                    <tr className="border-b border-slate-100"><td className="p-4 font-bold text-slate-500">Production:</td><td colSpan="3" className="p-4 text-slate-900 font-black">Insole</td></tr>

                                    <tr className="bg-slate-50 text-red-600 font-black uppercase text-[10px] tracking-wider">
                                        <td className="border border-slate-200 p-3 text-left">Section</td>
                                        <td className="border border-slate-200 p-3 text-center">Score</td>
                                        <td className="border border-slate-200 p-3 text-center">Level</td>
                                        <td className="border border-slate-200 p-3 text-center">Section Performance</td>
                                    </tr>

                                    {sections.map((s) => {
                                        const perf = summaryData[s.id]?.overall_performance;
                                        const isPass = perf !== undefined && Number(perf) >= Number(targetScore);
                                        return (
                                            <tr key={s.id} className="border border-slate-200 hover:bg-slate-50 transition-colors">
                                                <td className="p-4 text-slate-700 font-bold">{s.name}</td>
                                                <td className="p-4 text-center font-bold text-slate-800 border border-slate-200">{summaryData[s.id]?.total_score || 0}</td>
                                                <td className="p-4 text-center font-bold text-slate-800 border border-slate-200">{summaryData[s.id]?.total_level || 0}</td>
                                                <td className={`p-4 text-center font-black border border-slate-200 ${summaryData[s.id] ? (isPass ? 'text-emerald-700 bg-emerald-50/50' : 'text-rose-600 bg-rose-50/50') : 'text-slate-400'}`}>
                                                    {summaryData[s.id] ? `${summaryData[s.id].overall_performance}%` : "0%"}
                                                </td>
                                            </tr>
                                        );
                                    })}

                                    {(() => {
                                        const isOverallPass = Number(overallTotals.performance) >= Number(targetScore);
                                        return (
                                            <tr className={`${isOverallPass ? 'bg-emerald-600' : 'bg-rose-600'} text-white border border-slate-300 transition-colors`}>
                                                <td className="p-4 font-black text-lg">Overall Insole Performance:</td>
                                                <td className="p-4 text-center font-black text-xl border border-white/20">{overallTotals.score}</td>
                                                <td className="p-4 text-center font-black text-xl border border-white/20">{overallTotals.level}</td>
                                                <td className="p-4 text-center font-black text-2xl border border-white/20">{overallTotals.performance}%</td>
                                            </tr>
                                        );
                                    })()}
                                </tbody>
                            </table>
                        </div>
                    </div>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                        <div className="md:col-span-2 bg-white p-8 rounded-3xl shadow-sm border border-slate-100">
                            <h3 className="text-xl font-black text-slate-800 mb-8">Xu Hướng 15 Ngày</h3>
                            <div className="h-[400px]">
                                <ResponsiveContainer width="100%" height="100%">
                                    <LineChart data={historyData}>
                                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                                        <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fill: '#94a3b8', fontSize: 12 }} dy={10} />
                                        <YAxis domain={[0, 100]} axisLine={false} tickLine={false} tick={{ fill: '#94a3b8' }} />
                                        <Tooltip contentStyle={{ borderRadius: '24px', border: 'none', boxShadow: '0 20px 50px rgba(0,0,0,0.1)' }} />
                                        <Legend />
                                        {sections.map((s, idx) => (
                                            <Line key={s.id} type="monotone" dataKey={s.name} stroke={`hsl(${idx * 45}, 70%, 50%)`} strokeWidth={4} dot={{ r: 5, strokeWidth: 3, fill: 'white' }} activeDot={{ r: 8 }} />
                                        ))}
                                    </LineChart>
                                </ResponsiveContainer>
                            </div>
                        </div>

                        <div className="bg-white p-8 rounded-3xl shadow-sm border border-slate-100">
                            <h3 className="text-xl font-black text-slate-800 mb-8">Xếp Hạng Điểm Cao</h3>
                            <div className="h-[400px]">
                                <ResponsiveContainer width="100%" height="100%">
                                    <BarChart data={topSectionData} layout="vertical">
                                        <XAxis type="number" domain={[0, 100]} hide />
                                        <YAxis type="category" dataKey="name" axisLine={false} tickLine={false} tick={{ fill: '#64748b', fontSize: 11 }} width={150} />
                                        <Tooltip cursor={{ fill: '#f8fafc' }} contentStyle={{ borderRadius: '16px', border: 'none' }} />
                                        <Bar dataKey="score" radius={[0, 12, 12, 0]} barSize={24}>
                                            {topSectionData.map((entry, index) => (
                                                <Cell key={`cell-${index}`} fill={entry.score >= 90 ? '#22c55e' : entry.score >= 70 ? '#f59e0b' : '#ef4444'} />
                                            ))}
                                        </Bar>
                                    </BarChart>
                                </ResponsiveContainer>
                            </div>
                        </div>

                        <div className="grid grid-cols-1 gap-4">
                            <div className="bg-indigo-600 p-8 rounded-3xl text-white shadow-xl shadow-indigo-200 flex flex-col justify-center">
                                <p className="opacity-70 font-bold uppercase tracking-widest text-xs mb-2">Trung Bình Insole</p>
                                <p className="text-6xl font-black">{overallTotals.performance}%</p>
                            </div>
                            <div className="bg-white p-8 rounded-3xl border border-slate-100 shadow-sm flex flex-col justify-center">
                                <p className="text-slate-400 font-bold uppercase tracking-widest text-xs mb-2">Đã Hoàn Thành</p>
                                <p className="text-5xl font-black text-slate-800">{Object.keys(summaryData).length} / {sections.length}</p>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
