// Go AST 隔离提取 Worker（仅使用标准库 go/parser + go/ast + encoding/json）
// stdin:  {"entryPath": "<abs_path>"}
// stdout: AstExtractionResult 兼容 JSON（导出函数/方法/struct/interface + net/http/Gin/Echo/Chi 路由线索）
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"go/ast"
	"go/parser"
	"go/printer"
	"go/token"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
)

type Request struct {
	EntryPath string `json:"entryPath"`
}

type AstParameter struct {
	Name        string         `json:"name"`
	Optional    bool           `json:"optional"`
	TypeText    string         `json:"typeText"`
	Schema      map[string]any `json:"schema"`
	Description string         `json:"description,omitempty"`
}

type AstTsDocInfo struct {
	Summary     string `json:"summary,omitempty"`
	Description string `json:"description,omitempty"`
}

type AstSymbol struct {
	ID                 string                    `json:"id"`
	Name               string                    `json:"name"`
	QualifiedName      string                    `json:"qualifiedName"`
	Kind               string                    `json:"kind"`
	FilePath           string                    `json:"filePath"`
	RelativeFile       string                    `json:"relativeFile"`
	Line               int                       `json:"line"`
	FromDts            bool                      `json:"fromDts"`
	Signature          string                    `json:"signature"`
	Parameters         []AstParameter            `json:"parameters"`
	ReturnTypeText     string                    `json:"returnTypeText"`
	ReturnSchema       map[string]any            `json:"returnSchema"`
	Tsdoc              AstTsDocInfo              `json:"tsdoc"`
	Properties         map[string]map[string]any `json:"properties,omitempty"`
	RequiredProperties []string                  `json:"requiredProperties,omitempty"`
}

type GraphRouteBinding struct {
	Method               string `json:"method"`
	Path                 string `json:"path"`
	HandlerName          string `json:"handlerName,omitempty"`
	HandlerQualifiedName string `json:"handlerQualifiedName,omitempty"`
	FilePath             string `json:"filePath,omitempty"`
	Line                 int    `json:"line,omitempty"`
}

type ExtractionResult struct {
	EntryPath    string              `json:"entryPath"`
	RootDir      string              `json:"rootDir"`
	Lang         string              `json:"lang"`
	FilesScanned []string            `json:"filesScanned"`
	Symbols      []AstSymbol         `json:"symbols"`
	StaticRoutes []GraphRouteBinding `json:"staticRoutes"`
}

var httpMethods = map[string]bool{
	"GET": true, "POST": true, "PUT": true, "PATCH": true,
	"DELETE": true, "HEAD": true, "OPTIONS": true, "TRACE": true,
}

func exprString(fset *token.FileSet, expr ast.Expr) string {
	if expr == nil {
		return "any"
	}
	var buf bytes.Buffer
	_ = printer.Fprint(&buf, fset, expr)
	return buf.String()
}

func typeToSchema(fset *token.FileSet, expr ast.Expr) map[string]any {
	if expr == nil {
		return map[string]any{"type": "object"}
	}
	switch t := expr.(type) {
	case *ast.Ident:
		switch t.Name {
		case "string":
			return map[string]any{"type": "string"}
		case "int", "int8", "int16", "int32", "int64", "uint", "uint8", "uint16", "uint32", "uint64", "rune", "byte":
			return map[string]any{"type": "integer"}
		case "float32", "float64":
			return map[string]any{"type": "number"}
		case "bool":
			return map[string]any{"type": "boolean"}
		case "any", "error":
			return map[string]any{"type": "object"}
		default:
			if ast.IsExported(t.Name) {
				return map[string]any{"$ref": "#/components/schemas/" + t.Name}
			}
			return map[string]any{"type": "object"}
		}
	case *ast.StarExpr:
		inner := typeToSchema(fset, t.X)
		inner["nullable"] = true
		return inner
	case *ast.ArrayType:
		return map[string]any{"type": "array", "items": typeToSchema(fset, t.Elt)}
	case *ast.MapType:
		return map[string]any{"type": "object"}
	case *ast.SelectorExpr:
		if t.Sel.Name == "Time" {
			return map[string]any{"type": "string", "format": "date-time"}
		}
		return map[string]any{"type": "object"}
	default:
		_ = fset
		return map[string]any{"type": "object"}
	}
}

func parseDoc(cg *ast.CommentGroup) AstTsDocInfo {
	if cg == nil {
		return AstTsDocInfo{}
	}
	text := strings.TrimSpace(cg.Text())
	if text == "" {
		return AstTsDocInfo{}
	}
	firstLine := strings.Split(text, "\n")[0]
	return AstTsDocInfo{Summary: strings.TrimSpace(firstLine), Description: text}
}

func extractStringLit(expr ast.Expr) (string, bool) {
	bl, ok := expr.(*ast.BasicLit)
	if !ok || bl.Kind != token.STRING {
		return "", false
	}
	s := strings.Trim(bl.Value, "\"`")
	return s, true
}

func extractHandlerName(expr ast.Expr) string {
	switch e := expr.(type) {
	case *ast.Ident:
		return e.Name
	case *ast.SelectorExpr:
		return e.Sel.Name
	default:
		return ""
	}
}

func parseGoRoutePattern(raw string, defaultMethod string) (string, string) {
	trimmed := strings.TrimSpace(raw)
	parts := strings.SplitN(trimmed, " ", 2)
	if len(parts) == 2 && httpMethods[strings.ToUpper(parts[0])] {
		p := strings.TrimSpace(parts[1])
		if !strings.HasPrefix(p, "/") {
			p = "/" + p
		}
		return strings.ToUpper(parts[0]), p
	}
	if !strings.HasPrefix(trimmed, "/") {
		trimmed = "/" + trimmed
	}
	return defaultMethod, trimmed
}

func collectGoFiles(entry string) (string, []string, error) {
	info, err := os.Stat(entry)
	if err != nil {
		return "", nil, err
	}
	if !info.IsDir() {
		if strings.HasSuffix(entry, ".go") && !strings.HasSuffix(entry, "_test.go") {
			return filepath.Dir(entry), []string{entry}, nil
		}
		return filepath.Dir(entry), []string{}, nil
	}
	realRoot, err := filepath.EvalSymlinks(entry)
	if err != nil {
		realRoot = entry
	}
	var files []string
	err = filepath.WalkDir(entry, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		// 严禁跟随符号链接，防止读取工作区外部 Go 源码
		if d.Type()&fs.ModeSymlink != 0 {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if d.IsDir() {
			name := d.Name()
			if name == "vendor" || name == "node_modules" || strings.HasPrefix(name, ".") {
				if p != entry {
					return filepath.SkipDir
				}
			}
			return nil
		}
		if strings.HasSuffix(d.Name(), ".go") && !strings.HasSuffix(d.Name(), "_test.go") {
			realFile, evalErr := filepath.EvalSymlinks(p)
			if evalErr != nil {
				return nil
			}
			rel, relErr := filepath.Rel(realRoot, realFile)
			if relErr != nil || strings.HasPrefix(rel, "..") || filepath.IsAbs(rel) {
				return nil
			}
			files = append(files, p)
		}
		return nil
	})
	sort.Strings(files)
	return entry, files, err
}

func main() {
	raw, err := io.ReadAll(os.Stdin)
	if err != nil {
		fmt.Fprintf(os.Stderr, "failed reading stdin: %v\n", err)
		os.Exit(2)
	}
	var req Request
	if err := json.Unmarshal(raw, &req); err != nil || req.EntryPath == "" {
		fmt.Fprintf(os.Stderr, "invalid request JSON\n")
		os.Exit(2)
	}
	absEntry, err := filepath.Abs(req.EntryPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "invalid path: %v\n", err)
		os.Exit(2)
	}
	rootDir, files, err := collectGoFiles(absEntry)
	if err != nil {
		fmt.Fprintf(os.Stderr, "collect files failed: %v\n", err)
		os.Exit(2)
	}

	fset := token.NewFileSet()
	var symbols []AstSymbol
	var routes []GraphRouteBinding

	for _, filePath := range files {
		file, parseErr := parser.ParseFile(fset, filePath, nil, parser.ParseComments)
		if parseErr != nil {
			fmt.Fprintf(os.Stderr, "parse error in %s: %v\n", filePath, parseErr)
			os.Exit(3)
		}
		pkg := file.Name.Name
		rel, _ := filepath.Rel(rootDir, filePath)
		if rel == "" {
			rel = filepath.Base(filePath)
		}

		for _, decl := range file.Decls {
			switch d := decl.(type) {
			case *ast.GenDecl:
				if d.Tok != token.TYPE {
					continue
				}
				for _, spec := range d.Specs {
					ts, ok := spec.(*ast.TypeSpec)
					if !ok || !ast.IsExported(ts.Name.Name) {
						continue
					}
					doc := parseDoc(ts.Doc)
					if doc.Description == "" {
						doc = parseDoc(d.Doc)
					}
					line := fset.Position(ts.Pos()).Line
					qn := pkg + "." + ts.Name.Name

					switch st := ts.Type.(type) {
					case *ast.StructType:
						props := map[string]map[string]any{}
						var reqFields []string
						if st.Fields != nil {
							for _, field := range st.Fields.List {
								fieldSchema := typeToSchema(fset, field.Type)
								tagName := ""
								omitempty := false
								if field.Tag != nil {
									tagVal := strings.Trim(field.Tag.Value, "`")
									jsonTag := reflect.StructTag(tagVal).Get("json")
									if jsonTag == "-" {
										continue
									}
									if jsonTag != "" {
										parts := strings.Split(jsonTag, ",")
										tagName = parts[0]
										for _, opt := range parts[1:] {
											if opt == "omitempty" {
												omitempty = true
											}
										}
									}
								}
								for _, name := range field.Names {
									if !ast.IsExported(name.Name) {
										continue
									}
									key := name.Name
									if tagName != "" {
										key = tagName
									}
									props[key] = fieldSchema
									if !omitempty {
										reqFields = append(reqFields, key)
									}
								}
							}
						}
						schema := map[string]any{"type": "object", "properties": props}
						if len(reqFields) > 0 {
							schema["required"] = reqFields
						}
						symbols = append(symbols, AstSymbol{
							ID:                 qn,
							Name:               ts.Name.Name,
							QualifiedName:      qn,
							Kind:               "interface",
							FilePath:           filePath,
							RelativeFile:       rel,
							Line:               line,
							FromDts:            false,
							Signature:          "type " + ts.Name.Name + " struct",
							Parameters:         []AstParameter{},
							ReturnTypeText:     ts.Name.Name,
							ReturnSchema:       schema,
							Tsdoc:              doc,
							Properties:         props,
							RequiredProperties: reqFields,
						})
					case *ast.InterfaceType:
						symbols = append(symbols, AstSymbol{
							ID:             qn,
							Name:           ts.Name.Name,
							QualifiedName:  qn,
							Kind:           "interface",
							FilePath:       filePath,
							RelativeFile:   rel,
							Line:           line,
							FromDts:        false,
							Signature:      "type " + ts.Name.Name + " interface",
							Parameters:     []AstParameter{},
							ReturnTypeText: ts.Name.Name,
							ReturnSchema:   map[string]any{"type": "object"},
							Tsdoc:          doc,
						})
					}
				}
			case *ast.FuncDecl:
				// 检查函数体中的 HTTP 路由注册调用（无论函数本身是否导出，例如 main/RegisterRoutes）
				if d.Body != nil {
					ast.Inspect(d.Body, func(n ast.Node) bool {
						call, ok := n.(*ast.CallExpr)
						if !ok {
							return true
						}
						sel, ok := call.Fun.(*ast.SelectorExpr)
						if !ok {
							return true
						}
						fnName := sel.Sel.Name
						fnUpper := strings.ToUpper(fnName)
						callLine := fset.Position(call.Pos()).Line
						if fnName == "HandleFunc" && len(call.Args) >= 2 {
							if rawPath, ok := extractStringLit(call.Args[0]); ok {
								method, urlPath := parseGoRoutePattern(rawPath, "GET")
								hName := extractHandlerName(call.Args[1])
								routes = append(routes, GraphRouteBinding{
									Method:               method,
									Path:                 urlPath,
									HandlerName:          hName,
									HandlerQualifiedName: pkg + "." + hName,
									FilePath:             filePath,
									Line:                 callLine,
								})
							}
						} else if httpMethods[fnUpper] && len(call.Args) >= 2 {
							if rawPath, ok := extractStringLit(call.Args[0]); ok {
								_, urlPath := parseGoRoutePattern(rawPath, fnUpper)
								hName := extractHandlerName(call.Args[len(call.Args)-1])
								routes = append(routes, GraphRouteBinding{
									Method:               fnUpper,
									Path:                 urlPath,
									HandlerName:          hName,
									HandlerQualifiedName: pkg + "." + hName,
									FilePath:             filePath,
									Line:                 callLine,
								})
							}
						} else if fnName == "Handle" && len(call.Args) >= 3 {
							if rawMethod, ok1 := extractStringLit(call.Args[0]); ok1 {
								if rawPath, ok2 := extractStringLit(call.Args[1]); ok2 && httpMethods[strings.ToUpper(rawMethod)] {
									_, urlPath := parseGoRoutePattern(rawPath, strings.ToUpper(rawMethod))
									hName := extractHandlerName(call.Args[2])
									routes = append(routes, GraphRouteBinding{
										Method:               strings.ToUpper(rawMethod),
										Path:                 urlPath,
										HandlerName:          hName,
										HandlerQualifiedName: pkg + "." + hName,
										FilePath:             filePath,
										Line:                 callLine,
									})
								}
							}
						}
						return true
					})
				}

				if !ast.IsExported(d.Name.Name) {
					continue
				}
				recvName := ""
				kind := "function"
				if d.Recv != nil && len(d.Recv.List) > 0 {
					recvName = strings.TrimPrefix(exprString(fset, d.Recv.List[0].Type), "*")
					kind = "method"
				}
				qn := pkg + "." + d.Name.Name
				if recvName != "" {
					qn = pkg + "." + recvName + "." + d.Name.Name
				}
				params := []AstParameter{}
				var sigParams []string
				if d.Type.Params != nil {
					for _, field := range d.Type.Params.List {
						tText := exprString(fset, field.Type)
						schema := typeToSchema(fset, field.Type)
						if len(field.Names) == 0 {
							params = append(params, AstParameter{Name: "arg", Optional: false, TypeText: tText, Schema: schema})
							sigParams = append(sigParams, tText)
						} else {
							for _, nm := range field.Names {
								params = append(params, AstParameter{Name: nm.Name, Optional: false, TypeText: tText, Schema: schema})
								sigParams = append(sigParams, nm.Name+" "+tText)
							}
						}
					}
				}
				retText := "void"
				retSchema := map[string]any{"type": "object"}
				if d.Type.Results != nil && len(d.Type.Results.List) > 0 {
					var rets []string
					for _, r := range d.Type.Results.List {
						rets = append(rets, exprString(fset, r.Type))
					}
					retText = strings.Join(rets, ", ")
					retSchema = typeToSchema(fset, d.Type.Results.List[0].Type)
				}
				sig := fmt.Sprintf("func %s(%s) %s", d.Name.Name, strings.Join(sigParams, ", "), retText)
				if recvName != "" {
					sig = fmt.Sprintf("func (%s) %s(%s) %s", recvName, d.Name.Name, strings.Join(sigParams, ", "), retText)
				}
				symbols = append(symbols, AstSymbol{
					ID:             qn,
					Name:           d.Name.Name,
					QualifiedName:  qn,
					Kind:           kind,
					FilePath:       filePath,
					RelativeFile:   rel,
					Line:           fset.Position(d.Pos()).Line,
					FromDts:        false,
					Signature:      sig,
					Parameters:     params,
					ReturnTypeText: retText,
					ReturnSchema:   retSchema,
					Tsdoc:          parseDoc(d.Doc),
				})
			}
		}
	}

	if symbols == nil {
		symbols = []AstSymbol{}
	}
	if routes == nil {
		routes = []GraphRouteBinding{}
	}
	out := ExtractionResult{
		EntryPath:    absEntry,
		RootDir:      rootDir,
		Lang:         "go",
		FilesScanned: files,
		Symbols:      symbols,
		StaticRoutes: routes,
	}
	enc, _ := json.Marshal(out)
	_, _ = os.Stdout.Write(enc)
}
