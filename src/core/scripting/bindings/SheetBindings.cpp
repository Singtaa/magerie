#include "scripting/bindings/SheetBindings.h"
#include "scripting/bindings/BindingServices.h"
#include "scripting/bindings/JSBytes.h"
#include "sheet/SheetRegistry.h"

#include <cstdint>
#include <cstdio>
#include <optional>
#include <string>

namespace magerie {

namespace {

SheetRegistry* Sheets(JSContext* c) {
    const BindingServices* svc = JSRuntime::Services(c);
    return svc ? svc->sheets : nullptr;
}

std::string StringArg(JSContext* c, ::JSValueConst v) {
    const char* s = JS_ToCString(c, v);
    if (!s) return {};
    std::string out(s);
    JS_FreeCString(c, s);
    return out;
}

// The workbook named by argv[0], or null.
SheetEngine* EngineArg(JSContext* c, int argc, ::JSValue* argv) {
    SheetRegistry* sheets = Sheets(c);
    if (!sheets || argc < 1 || !JS_IsString(argv[0])) return nullptr;
    return sheets->Get(StringArg(c, argv[0]));
}

// sheet, row, column from argv[1..3]; false on a non-number.
bool CellArgs(JSContext* c, int argc, ::JSValue* argv, uint32_t& sheet, int32_t& row, int32_t& column) {
    if (argc < 4) return false;
    int32_t s = 0;
    if (JS_ToInt32(c, &s, argv[1]) || JS_ToInt32(c, &row, argv[2]) || JS_ToInt32(c, &column, argv[3])) return false;
    if (s < 0) return false;
    sheet = static_cast<uint32_t>(s);
    return true;
}

JSValue StringOrNull(JSContext* c, const std::optional<std::string>& s) {
    return s ? JSValue(c, JS_NewStringLen(c, s->data(), s->size())) : JSValue(c, JS_NULL);
}

JSValue Bool(JSContext* c, bool b) {
    return JSValue(c, b ? JS_TRUE : JS_FALSE);
}

// A call that changed a workbook repaints the grid that shows it: the
// element reads the model live, so no React render carries the change.
JSValue Changed(JSContext* c, bool ok) {
    if (ok) {
        if (const BindingServices* svc = JSRuntime::Services(c)) svc->MarkRenderDirty();
    }
    return Bool(c, ok);
}

// Int32 args argv[from..from+n-1]; false on a non-number.
bool Ints(JSContext* c, int argc, ::JSValue* argv, int from, int n, int32_t* out) {
    if (argc < from + n) return false;
    for (int i = 0; i < n; ++i) {
        if (JS_ToInt32(c, &out[i], argv[from + i])) return false;
    }
    return true;
}

// insert / delete: (id, sheet, "column" | "row", at, count).
JSValue InsertOrDelete(JSContext* c, int argc, ::JSValue* argv, bool insert) {
    SheetEngine* e = EngineArg(c, argc, argv);
    int32_t sheetIndex = 0, at = 0, count = 0;
    if (!e || argc < 5 || !JS_IsString(argv[2]) || JS_ToInt32(c, &sheetIndex, argv[1]) || sheetIndex < 0
        || JS_ToInt32(c, &at, argv[3]) || JS_ToInt32(c, &count, argv[4]) || at < 1 || count < 1) {
        return JSValue(c, JS_NewInt32(c, -1));
    }
    const bool isColumn = StringArg(c, argv[2]) == "column";
    const int n = insert ? e->Insert(static_cast<uint32_t>(sheetIndex), isColumn, at, count)
                         : e->Delete(static_cast<uint32_t>(sheetIndex), isColumn, at, count);
    if (n > 0) {
        if (const BindingServices* svc = JSRuntime::Services(c)) svc->MarkRenderDirty();
    }
    return JSValue(c, JS_NewInt32(c, n));
}

} // namespace

void SheetBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    auto sheet = runtime.NewObject();

    // create(): id | null
    sheet.SetProperty("create", runtime.NewFunction("create",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            SheetRegistry* sheets = Sheets(c);
            if (!sheets) return JSValue(c, JS_NULL);
            auto engine = SheetEngine::Create();
            if (!engine) return JSValue(c, JS_NULL);
            std::string id = sheets->Add(std::move(engine));
            return JSValue(c, JS_NewStringLen(c, id.data(), id.size()));
        }));

    // fromBytes(bytes: ArrayBuffer | Uint8Array): id | null
    sheet.SetProperty("fromBytes", runtime.NewFunction("fromBytes",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetRegistry* sheets = Sheets(c);
            if (!sheets || argc < 1) return JSValue(c, JS_NULL);
            const JSBytes bytes = ReadJSBytes(c, argv[0]);   // an ArrayBuffer or a typed array (#1093)
            if (!bytes.data) return JSValue(c, JS_NULL);
            auto engine = SheetEngine::FromBytes(bytes.data, bytes.size);
            if (!engine) return JSValue(c, JS_NULL);
            std::string id = sheets->Add(std::move(engine));
            return JSValue(c, JS_NewStringLen(c, id.data(), id.size()));
        }));

    // fromXlsxFile(path): id | null. The file is read natively.
    sheet.SetProperty("fromXlsxFile", runtime.NewFunction("fromXlsxFile",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetRegistry* sheets = Sheets(c);
            if (!sheets || argc < 1) return JSValue(c, JS_NULL);
            auto engine = SheetEngine::FromXlsxFile(StringArg(c, argv[0]));
            if (!engine) return JSValue(c, JS_NULL);
            std::string id = sheets->Add(std::move(engine));
            return JSValue(c, JS_NewStringLen(c, id.data(), id.size()));
        }));

    // release(id): boolean
    sheet.SetProperty("release", runtime.NewFunction("release",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetRegistry* sheets = Sheets(c);
            if (!sheets || argc < 1 || !JS_IsString(argv[0])) return Bool(c, false);
            return Bool(c, sheets->Release(StringArg(c, argv[0])));
        }));

    // count(): number of live workbooks
    sheet.SetProperty("count", runtime.NewFunction("count",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            SheetRegistry* sheets = Sheets(c);
            return JSValue(c, JS_NewInt32(c, sheets ? static_cast<int32_t>(sheets->Count()) : 0));
        }));

    // setInput(id, sheet, row, column, text): boolean
    sheet.SetProperty("setInput", runtime.NewFunction("setInput",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            uint32_t s = 0;
            int32_t row = 0, column = 0;
            if (!e || argc < 5 || !CellArgs(c, argc, argv, s, row, column)) return Bool(c, false);
            return Changed(c, e->SetInput(s, row, column, StringArg(c, argv[4])));
        }));

    // formattedValue(id, sheet, row, column): string | null
    sheet.SetProperty("formattedValue", runtime.NewFunction("formattedValue",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            uint32_t s = 0;
            int32_t row = 0, column = 0;
            if (!e || !CellArgs(c, argc, argv, s, row, column)) return JSValue(c, JS_NULL);
            return StringOrNull(c, e->FormattedValue(s, row, column));
        }));

    // content(id, sheet, row, column): string | null
    sheet.SetProperty("content", runtime.NewFunction("content",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            uint32_t s = 0;
            int32_t row = 0, column = 0;
            if (!e || !CellArgs(c, argc, argv, s, row, column)) return JSValue(c, JS_NULL);
            return StringOrNull(c, e->Content(s, row, column));
        }));

    // editText(id, sheet, row, column): string | null. The cell editor's
    // text: a text cell's rich text as markdown, anything else as typed.
    sheet.SetProperty("editText", runtime.NewFunction("editText",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            uint32_t s = 0;
            int32_t row = 0, column = 0;
            if (!e || !CellArgs(c, argc, argv, s, row, column)) return JSValue(c, JS_NULL);
            return StringOrNull(c, e->EditText(s, row, column));
        }));

    // setEditText(id, sheet, row, column, text): boolean. One undo step.
    sheet.SetProperty("setEditText", runtime.NewFunction("setEditText",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            uint32_t s = 0;
            int32_t row = 0, column = 0;
            if (!e || argc < 5 || !CellArgs(c, argc, argv, s, row, column) || !JS_IsString(argv[4])) return Bool(c, false);
            return Changed(c, e->SetEditText(s, row, column, StringArg(c, argv[4])));
        }));

    // undo(id) / redo(id): boolean (true if a change was undone / redone)
    sheet.SetProperty("undo", runtime.NewFunction("undo",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            return Changed(c, e && e->Undo());
        }));
    sheet.SetProperty("redo", runtime.NewFunction("redo",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            return Changed(c, e && e->Redo());
        }));

    // newSheet(id): boolean; sheetCount(id): number (-1 for no workbook)
    sheet.SetProperty("newSheet", runtime.NewFunction("newSheet",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            return Changed(c, e && e->NewSheet());
        }));
    sheet.SetProperty("sheetCount", runtime.NewFunction("sheetCount",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            return JSValue(c, JS_NewInt32(c, e ? e->SheetCount() : -1));
        }));

    // view(id): { sheet, row, column, range: [r0, c0, r1, c1], topRow,
    // leftColumn, frozenRows, frozenColumns } | null. The selection and the
    // scroll position live in the workbook.
    sheet.SetProperty("view", runtime.NewFunction("view",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            auto v = e ? e->GetView() : std::nullopt;
            if (!v) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "sheet", JS_NewUint32(c, v->sheet));
            JS_SetPropertyStr(c, obj, "row", JS_NewInt32(c, v->row));
            JS_SetPropertyStr(c, obj, "column", JS_NewInt32(c, v->column));
            ::JSValue range = JS_NewArray(c);
            for (uint32_t i = 0; i < 4; ++i) JS_SetPropertyUint32(c, range, i, JS_NewInt32(c, v->range[i]));
            JS_SetPropertyStr(c, obj, "range", range);
            JS_SetPropertyStr(c, obj, "topRow", JS_NewInt32(c, v->topRow));
            JS_SetPropertyStr(c, obj, "leftColumn", JS_NewInt32(c, v->leftColumn));
            JS_SetPropertyStr(c, obj, "frozenRows", JS_NewInt32(c, v->frozenRows));
            JS_SetPropertyStr(c, obj, "frozenColumns", JS_NewInt32(c, v->frozenColumns));
            JS_SetPropertyStr(c, obj, "offsetY", JS_NewFloat64(c, v->offsetY));
            JS_SetPropertyStr(c, obj, "offsetX", JS_NewFloat64(c, v->offsetX));
            return JSValue(c, obj);
        }));

    // selectCell(id, row, column) / selectTo(id, row, column): boolean.
    // selectTo extends the selection from the active cell (a drag, a Shift-click).
    sheet.SetProperty("selectCell", runtime.NewFunction("selectCell",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t a[2];
            return Changed(c, e && Ints(c, argc, argv, 1, 2, a) && e->SelectCell(a[0], a[1]));
        }));
    sheet.SetProperty("selectTo", runtime.NewFunction("selectTo",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t a[2];
            return Changed(c, e && Ints(c, argc, argv, 1, 2, a) && e->SelectTo(a[0], a[1]));
        }));
    // selectRange(id, row, column, lastRow, lastColumn): boolean; (row, column) is active.
    sheet.SetProperty("selectRange", runtime.NewFunction("selectRange",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t a[4];
            return Changed(c, e && Ints(c, argc, argv, 1, 4, a) && e->SelectRange(a[0], a[1], a[2], a[3]));
        }));
    // addRange(id, row, column, lastRow, lastColumn): boolean. Adds a range to
    // the selection as its active one (Cmd/Ctrl+click or drag).
    sheet.SetProperty("addRange", runtime.NewFunction("addRange",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t a[4];
            return Changed(c, e && Ints(c, argc, argv, 1, 4, a) && e->AddRange(a[0], a[1], a[2], a[3]));
        }));
    // ranges(id): [row, column, lastRow, lastColumn][] in the order added,
    // the active one last; [] for an unknown id.
    sheet.SetProperty("ranges", runtime.NewFunction("ranges",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            ::JSValue list = JS_NewArray(c);
            if (!e) return JSValue(c, list);
            uint32_t i = 0;
            for (const SheetEngine::Range& r : e->Ranges()) {
                ::JSValue item = JS_NewArray(c);
                JS_SetPropertyUint32(c, item, 0, JS_NewInt32(c, r.row));
                JS_SetPropertyUint32(c, item, 1, JS_NewInt32(c, r.column));
                JS_SetPropertyUint32(c, item, 2, JS_NewInt32(c, r.lastRow));
                JS_SetPropertyUint32(c, item, 3, JS_NewInt32(c, r.lastColumn));
                JS_SetPropertyUint32(c, list, i++, item);
            }
            return JSValue(c, list);
        }));
    // scrollTo(id, topRow, leftColumn): boolean; the first row and column past the frozen panes.
    sheet.SetProperty("scrollTo", runtime.NewFunction("scrollTo",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t a[2];
            return Changed(c, e && Ints(c, argc, argv, 1, 2, a) && e->ScrollTo(a[0], a[1]));
        }));
    // scrollBy(id, dx, dy): boolean, true if the grid moved. Points, positive
    // down and right; part rows and columns included (smooth scrolling).
    sheet.SetProperty("scrollBy", runtime.NewFunction("scrollBy",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            double dx = 0, dy = 0;
            if (!e || argc < 3 || JS_ToFloat64(c, &dx, argv[1]) || JS_ToFloat64(c, &dy, argv[2])) return Bool(c, false);
            return Changed(c, e->ScrollBy(static_cast<float>(dx), static_cast<float>(dy)));
        }));
    // navigate(id, key, extend, toEdge): boolean, true if the key moved the
    // selection ("ArrowLeft/Right/Up/Down", "PageUp/Down"); extend = Shift,
    // toEdge = the command key (to the edge of the data).
    sheet.SetProperty("navigate", runtime.NewFunction("navigate",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            if (!e || argc < 2 || !JS_IsString(argv[1])) return Bool(c, false);
            const bool extend = argc > 2 && JS_ToBool(c, argv[2]) > 0;
            const bool toEdge = argc > 3 && JS_ToBool(c, argv[3]) > 0;
            return Changed(c, e->Navigate(StringArg(c, argv[1]), extend, toEdge));
        }));
    // setFrozen(id, sheet, rows, columns): boolean, one undo step.
    sheet.SetProperty("setFrozen", runtime.NewFunction("setFrozen",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t a[3];
            if (!e || !Ints(c, argc, argv, 1, 3, a) || a[0] < 0) return Bool(c, false);
            return Changed(c, e->SetFrozen(static_cast<uint32_t>(a[0]), a[1], a[2]));
        }));
    // setRangeBold(id, sheet, row, column, lastRow, lastColumn, bold): boolean, one undo step.
    sheet.SetProperty("setRangeBold", runtime.NewFunction("setRangeBold",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t a[5];
            if (!e || argc < 7 || !Ints(c, argc, argv, 1, 5, a) || a[0] < 0) return Bool(c, false);
            return Changed(c, e->SetRangeBold(static_cast<uint32_t>(a[0]), a[1], a[2], a[3], a[4], JS_ToBool(c, argv[6]) > 0));
        }));

    // fill(id, sheet, row, column, lastRow, lastColumn, "down" | "right", to):
    // boolean, one undo step.
    sheet.SetProperty("fill", runtime.NewFunction("fill",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t a[5];
            int32_t to = 0;
            if (!e || argc < 8 || !Ints(c, argc, argv, 1, 5, a) || a[0] < 0 || !JS_IsString(argv[6]) || JS_ToInt32(c, &to, argv[7])) {
                return Bool(c, false);
            }
            const bool down = StringArg(c, argv[6]) == "down";
            return Changed(c, e->Fill(static_cast<uint32_t>(a[0]), a[1], a[2], a[3], a[4], down, to));
        }));

    // setRangeStyle(id, sheet, row, column, lastRow, lastColumn, path, value):
    // boolean, one undo step. numberFormat(id, sheet, row, column): string | null.
    sheet.SetProperty("setRangeStyle", runtime.NewFunction("setRangeStyle",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t a[5];
            if (!e || argc < 8 || !Ints(c, argc, argv, 1, 5, a) || a[0] < 0 || !JS_IsString(argv[6]) || !JS_IsString(argv[7])) {
                return Bool(c, false);
            }
            return Changed(c, e->SetRangeStyle(static_cast<uint32_t>(a[0]), a[1], a[2], a[3], a[4], StringArg(c, argv[6]), StringArg(c, argv[7])));
        }));
    // cellStyle(id, sheet, row, column): { bold, italic, underline } | null.
    sheet.SetProperty("cellStyle", runtime.NewFunction("cellStyle",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            uint32_t s = 0;
            int32_t row = 0, column = 0;
            if (!e || !CellArgs(c, argc, argv, s, row, column)) return JSValue(c, JS_NULL);
            SheetEngine::CellStyle style;
            if (!e->Display(s, row, column, style)) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "bold", JS_NewBool(c, style.bold));
            JS_SetPropertyStr(c, obj, "italic", JS_NewBool(c, style.italic));
            JS_SetPropertyStr(c, obj, "underline", JS_NewBool(c, style.underline));
            JS_SetPropertyStr(c, obj, "strike", JS_NewBool(c, style.strike));
            using A = SheetEngine::Align;
            using V = SheetEngine::VAlign;
            JS_SetPropertyStr(c, obj, "align", JS_NewString(c, style.align == A::Right ? "right" : style.align == A::Center ? "center" : "left"));
            JS_SetPropertyStr(c, obj, "valign", JS_NewString(c, style.valign == V::Top ? "top" : style.valign == V::Center ? "center" : "bottom"));
            JS_SetPropertyStr(c, obj, "wrap", JS_NewBool(c, style.wrap));
            // "#RRGGBB", or null for the grid's own colour.
            auto hex = [c](uint32_t rgba) -> ::JSValue {
                if (rgba == 0) return JS_NULL;
                char buf[8];
                std::snprintf(buf, sizeof buf, "#%06X", static_cast<unsigned>(rgba >> 8));
                return JS_NewString(c, buf);
            };
            JS_SetPropertyStr(c, obj, "color", hex(style.textRgba));
            JS_SetPropertyStr(c, obj, "fill", hex(style.fillRgba));
            return JSValue(c, obj);
        }));

    // cellRuns(id, sheet, row, column): the cell's rich text (#1088), each
    // run its text and the settings it gives over the cell's look, or null
    // when the cell has none.
    sheet.SetProperty("cellRuns", runtime.NewFunction("cellRuns",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            uint32_t s = 0;
            int32_t row = 0, column = 0;
            if (!e || !CellArgs(c, argc, argv, s, row, column)) return JSValue(c, JS_NULL);
            SheetEngine::CellStyle style;
            auto text = e->Display(s, row, column, style);
            if (!text || style.runs == 0) return JSValue(c, JS_NULL);
            ::JSValue list = JS_NewArray(c);
            uint32_t i = 0;
            for (const SheetEngine::Run& run : e->CellRuns(s, row, column)) {
                if (run.end > text->size() || run.start >= run.end) continue;
                ::JSValue obj = JS_NewObject(c);
                JS_SetPropertyStr(c, obj, "text", JS_NewString(c, text->substr(run.start, run.end - run.start).c_str()));
                auto flag = [&](const char* name, int8_t v) {
                    if (v >= 0) JS_SetPropertyStr(c, obj, name, JS_NewBool(c, v == 1));
                };
                flag("bold", run.bold);
                flag("italic", run.italic);
                flag("underline", run.underline);
                flag("strike", run.strike);
                if (run.code) JS_SetPropertyStr(c, obj, "code", JS_NewBool(c, true));
                if (run.link) JS_SetPropertyStr(c, obj, "link", JS_NewBool(c, true));
                if (run.colorRgba != 0) {
                    char buf[8];
                    std::snprintf(buf, sizeof buf, "#%06X", static_cast<unsigned>(run.colorRgba >> 8));
                    JS_SetPropertyStr(c, obj, "color", JS_NewString(c, buf));
                }
                JS_SetPropertyUint32(c, list, i++, obj);
            }
            return JSValue(c, list);
        }));
    // cellLinks(id, sheet, row, column): the links in the cell's text, each
    // its text and the address it opens (a web or mail address; others
    // are left out), in order; [] for none. Touching runs to one address
    // (a link partly bold) are one link.
    sheet.SetProperty("cellLinks", runtime.NewFunction("cellLinks",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            uint32_t s = 0;
            int32_t row = 0, column = 0;
            ::JSValue list = JS_NewArray(c);
            if (!e || !CellArgs(c, argc, argv, s, row, column)) return JSValue(c, list);
            SheetEngine::CellStyle style;
            auto text = e->Display(s, row, column, style);
            if (!text || style.runs == 0) return JSValue(c, list);
            std::string lastUrl, lastText;
            uint32_t lastEnd = 0, i = 0;
            auto flush = [&]() {
                if (lastUrl.empty()) return;
                ::JSValue obj = JS_NewObject(c);
                JS_SetPropertyStr(c, obj, "text", JS_NewString(c, lastText.c_str()));
                JS_SetPropertyStr(c, obj, "url", JS_NewString(c, lastUrl.c_str()));
                JS_SetPropertyUint32(c, list, i++, obj);
                lastUrl.clear();
                lastText.clear();
            };
            for (const SheetEngine::Run& run : e->CellRuns(s, row, column)) {
                if (!run.link || run.end > text->size() || run.start >= run.end) continue;
                const auto url = e->CellLink(s, row, column, run.start);
                if (!url) continue;
                if (*url == lastUrl && run.start == lastEnd) {
                    lastText += text->substr(run.start, run.end - run.start);
                } else {
                    flush();
                    lastUrl = *url;
                    lastText = text->substr(run.start, run.end - run.start);
                }
                lastEnd = run.end;
            }
            flush();
            return JSValue(c, list);
        }));
    sheet.SetProperty("numberFormat", runtime.NewFunction("numberFormat",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            uint32_t s = 0;
            int32_t row = 0, column = 0;
            if (!e || !CellArgs(c, argc, argv, s, row, column)) return JSValue(c, JS_NULL);
            return StringOrNull(c, e->NumberFormat(s, row, column));
        }));

    // sheetCsv(id, sheet): string | null. The used range from A1, as shown.
    sheet.SetProperty("sheetCsv", runtime.NewFunction("sheetCsv",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t index = 0;
            if (!e || argc < 2 || JS_ToInt32(c, &index, argv[1]) || index < 0) return JSValue(c, JS_NULL);
            return StringOrNull(c, e->SheetCsv(static_cast<uint32_t>(index)));
        }));

    // tables(id, maxRows, maxColumns): string | null. Every sheet's typed cells
    // as JSON, for a table wire.
    sheet.SetProperty("tables", runtime.NewFunction("tables",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t rows = 0, columns = 0;
            if (!e || argc < 3 || JS_ToInt32(c, &rows, argv[1]) || JS_ToInt32(c, &columns, argv[2]) || rows < 1 || columns < 1) return JSValue(c, JS_NULL);
            return StringOrNull(c, e->Tables(rows, columns));
        }));

    // sheetNames(id): string[] (empty for an unknown id).
    sheet.SetProperty("sheetNames", runtime.NewFunction("sheetNames",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            ::JSValue list = JS_NewArray(c);
            if (!e) return JSValue(c, list);
            const std::vector<std::string> names = e->SheetNames();
            for (uint32_t i = 0; i < names.size(); ++i) {
                JS_SetPropertyUint32(c, list, i, JS_NewStringLen(c, names[i].data(), names[i].size()));
            }
            return JSValue(c, list);
        }));

    // selectSheet(id, sheet): boolean. Shows it; not an undo step.
    sheet.SetProperty("selectSheet", runtime.NewFunction("selectSheet",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t index = 0;
            if (!e || argc < 2 || JS_ToInt32(c, &index, argv[1]) || index < 0) return Bool(c, false);
            const bool ok = e->SelectSheet(static_cast<uint32_t>(index));
            if (ok) {
                if (const BindingServices* svc = JSRuntime::Services(c)) svc->MarkRenderDirty();
            }
            return Bool(c, ok);
        }));

    // renameSheet(id, sheet, name) / deleteSheet(id, sheet): boolean, one undo step.
    sheet.SetProperty("renameSheet", runtime.NewFunction("renameSheet",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t index = 0;
            if (!e || argc < 3 || JS_ToInt32(c, &index, argv[1]) || index < 0 || !JS_IsString(argv[2])) return Bool(c, false);
            return Changed(c, e->RenameSheet(static_cast<uint32_t>(index), StringArg(c, argv[2])));
        }));
    sheet.SetProperty("deleteSheet", runtime.NewFunction("deleteSheet",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t index = 0;
            if (!e || argc < 2 || JS_ToInt32(c, &index, argv[1]) || index < 0) return Bool(c, false);
            return Changed(c, e->DeleteSheet(static_cast<uint32_t>(index)));
        }));

    // resize(id, sheet, "column" | "row", start, end, size): boolean, one undo step.
    sheet.SetProperty("resize", runtime.NewFunction("resize",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t sheetIndex = 0, from = 0, to = 0;
            double size = 0;
            if (!e || argc < 6 || !JS_IsString(argv[2]) || JS_ToInt32(c, &sheetIndex, argv[1]) || sheetIndex < 0
                || JS_ToInt32(c, &from, argv[3]) || JS_ToInt32(c, &to, argv[4]) || JS_ToFloat64(c, &size, argv[5])) {
                return Bool(c, false);
            }
            const bool isColumn = StringArg(c, argv[2]) == "column";
            return Changed(c, e->Resize(static_cast<uint32_t>(sheetIndex), isColumn, from, to, size));
        }));

    // trackSize(id, sheet, "column" | "row", index): the width or height in
    // points as the grid draws it (0 when hidden), or -1.
    sheet.SetProperty("trackSize", runtime.NewFunction("trackSize",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t sheetIndex = 0, index = 0;
            if (!e || argc < 4 || !JS_IsString(argv[2]) || JS_ToInt32(c, &sheetIndex, argv[1]) || sheetIndex < 0
                || JS_ToInt32(c, &index, argv[3])) {
                return JSValue(c, JS_NewFloat64(c, -1));
            }
            const uint32_t s = static_cast<uint32_t>(sheetIndex);
            const float size = StringArg(c, argv[2]) == "column" ? e->ColumnWidth(s, index) : e->RowHeight(s, index);
            return JSValue(c, JS_NewFloat64(c, size));
        }));

    // insert(id, sheet, "column" | "row", at, count): the count inserted (at
    // most 1000), or -1. delete(...): the count deleted (0: nothing there),
    // or -1. One undo step each.
    sheet.SetProperty("insert", runtime.NewFunction("insert",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue { return InsertOrDelete(c, argc, argv, true); }));
    sheet.SetProperty("delete", runtime.NewFunction("delete",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue { return InsertOrDelete(c, argc, argv, false); }));

    // copy(id, cut): { tsv, html } | null. The selection into the sheet
    // clipboard (one per process: a paste in any workbook finds it); the two
    // strings are for the OS clipboard. A cut empties its source on paste.
    sheet.SetProperty("copy", runtime.NewFunction("copy",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            if (!e) return JSValue(c, JS_NULL);
            const bool cut = argc > 1 && JS_ToBool(c, argv[1]) == 1;
            std::optional<SheetEngine::Copied> copied = e->Copy(cut);
            if (!copied) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "tsv", JS_NewStringLen(c, copied->tsv.data(), copied->tsv.size()));
            JS_SetPropertyStr(c, obj, "html", JS_NewStringLen(c, copied->html.data(), copied->html.size()));
            return JSValue(c, obj);
        }));

    // pasteCopy(id, clipboardText): the engine undo steps made (1, or more
    // when it settles merged cells; undone together), 0 the clipboard holds
    // something else, -1 an error.
    sheet.SetProperty("pasteCopy", runtime.NewFunction("pasteCopy",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            if (!e || argc < 2 || !JS_IsString(argv[1])) return JSValue(c, JS_NewInt32(c, -1));
            const int rc = e->PasteCopy(StringArg(c, argv[1]));
            if (rc >= 1) {
                if (const BindingServices* svc = JSRuntime::Services(c)) svc->MarkRenderDirty();
            }
            return JSValue(c, JS_NewInt32(c, rc));
        }));

    // importDelimited(id, sheet, row, column, text, delimiter, markdown?): rows
    // imported, or -1. One undo step; delimiter "\t", ",", ";" or "|";
    // markdown (a paste) reads text fields' marks as runs.
    sheet.SetProperty("importDelimited", runtime.NewFunction("importDelimited",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t a[3];
            if (!e || argc < 6 || !Ints(c, argc, argv, 1, 3, a) || a[0] < 0 || !JS_IsString(argv[4]) || !JS_IsString(argv[5])) {
                return JSValue(c, JS_NewInt32(c, -1));
            }
            const std::string delimiter = StringArg(c, argv[5]);
            if (delimiter != "\t" && delimiter != "," && delimiter != ";" && delimiter != "|") return JSValue(c, JS_NewInt32(c, -1));
            const bool markdown = argc > 6 && JS_ToBool(c, argv[6]) == 1;
            const int rows = e->ImportDelimited(static_cast<uint32_t>(a[0]), a[1], a[2], StringArg(c, argv[4]), delimiter[0], markdown);
            if (rows >= 0) {
                if (const BindingServices* svc = JSRuntime::Services(c)) svc->MarkRenderDirty();
            }
            return JSValue(c, JS_NewInt32(c, rows));
        }));

    // importHtml(id, sheet, row, column, html): { rows, steps }, or null (no
    // table). Values typed, with the table's look and sizes; steps is the
    // engine undo steps made, undone together.
    sheet.SetProperty("importHtml", runtime.NewFunction("importHtml",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t a[3];
            if (!e || argc < 5 || !Ints(c, argc, argv, 1, 3, a) || a[0] < 0 || !JS_IsString(argv[4])) {
                return JSValue(c, JS_NULL);
            }
            int steps = 0;
            const int rows = e->ImportHtml(static_cast<uint32_t>(a[0]), a[1], a[2], StringArg(c, argv[4]), steps);
            if (rows < 0) return JSValue(c, JS_NULL);
            if (const BindingServices* svc = JSRuntime::Services(c)) svc->MarkRenderDirty();
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "rows", JS_NewInt32(c, rows));
            JS_SetPropertyStr(c, obj, "steps", JS_NewInt32(c, steps));
            return JSValue(c, obj);
        }));

    // clearRange(id, sheet, row, column, lastRow, lastColumn): boolean, one undo step.
    sheet.SetProperty("clearRange", runtime.NewFunction("clearRange",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t a[5];
            if (!e || !Ints(c, argc, argv, 1, 5, a) || a[0] < 0) return Bool(c, false);
            return Changed(c, e->ClearRange(static_cast<uint32_t>(a[0]), a[1], a[2], a[3], a[4]));
        }));

    // merge(id, sheet, row, column, lastRow, lastColumn): the engine undo steps
    // made (undone together), or -1. The first value in reading order stays,
    // at the top-left.
    sheet.SetProperty("merge", runtime.NewFunction("merge",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t a[5];
            if (!e || !Ints(c, argc, argv, 1, 5, a) || a[0] < 0) return JSValue(c, JS_NewInt32(c, -1));
            const int steps = e->Merge(static_cast<uint32_t>(a[0]), a[1], a[2], a[3], a[4]);
            if (steps > 0) {
                if (const BindingServices* svc = JSRuntime::Services(c)) svc->MarkRenderDirty();
            }
            return JSValue(c, JS_NewInt32(c, steps));
        }));

    // unmerge(id, sheet, row, column, lastRow, lastColumn): boolean, one undo
    // step; false with no merged cell there.
    sheet.SetProperty("unmerge", runtime.NewFunction("unmerge",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t a[5];
            if (!e || !Ints(c, argc, argv, 1, 5, a) || a[0] < 0) return Bool(c, false);
            return Changed(c, e->Unmerge(static_cast<uint32_t>(a[0]), a[1], a[2], a[3], a[4]));
        }));

    // merges(id, sheet): the sheet's merged cells, each [row, column,
    // lastRow, lastColumn].
    sheet.SetProperty("merges", runtime.NewFunction("merges",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            int32_t a[1];
            ::JSValue list = JS_NewArray(c);
            if (!e || !Ints(c, argc, argv, 1, 1, a) || a[0] < 0) return JSValue(c, list);
            uint32_t i = 0;
            for (const SheetEngine::MergedCell& m : e->Merges(static_cast<uint32_t>(a[0]))) {
                ::JSValue item = JS_NewArray(c);
                const int32_t v[4] = { m.row, m.column, m.lastRow, m.lastColumn };
                for (uint32_t k = 0; k < 4; ++k) JS_SetPropertyUint32(c, item, k, JS_NewInt32(c, v[k]));
                JS_SetPropertyUint32(c, list, i++, item);
            }
            return JSValue(c, list);
        }));

    // revision(id): a number that changes with every edit to cells, styles or
    // sheets (not the selection or scroll); -1 for an unknown id. A save
    // compares it to skip an unchanged workbook.
    sheet.SetProperty("revision", runtime.NewFunction("revision",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            return JSValue(c, JS_NewFloat64(c, e ? static_cast<double>(e->Revision()) : -1.0));
        }));

    // toBytes(id): ArrayBuffer | null
    sheet.SetProperty("toBytes", runtime.NewFunction("toBytes",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            if (!e) return JSValue(c, JS_NULL);
            std::vector<uint8_t> bytes = e->ToBytes();
            if (bytes.empty()) return JSValue(c, JS_NULL);
            return JSValue(c, JS_NewArrayBufferCopy(c, bytes.data(), bytes.size()));
        }));

    // toXlsxFile(id, path): boolean
    sheet.SetProperty("toXlsxFile", runtime.NewFunction("toXlsxFile",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SheetEngine* e = EngineArg(c, argc, argv);
            if (!e || argc < 2) return JSValue(c, JS_FALSE);
            return JSValue(c, e->ToXlsxFile(StringArg(c, argv[1])) ? JS_TRUE : JS_FALSE);
        }));

    // lastError(): why the last failed engine call failed ("" if it did not)
    sheet.SetProperty("lastError", runtime.NewFunction("lastError",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            std::string e = SheetEngine::LastError();
            return JSValue(c, JS_NewStringLen(c, e.data(), e.size()));
        }));

    magerieNS.SetProperty("sheet", std::move(sheet));
}

} // namespace magerie
