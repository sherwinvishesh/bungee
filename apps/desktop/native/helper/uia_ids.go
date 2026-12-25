// The order of UI Automation's interface methods, and the numbers of its properties,
// patterns and control types. Extracted by a script from the bindings Microsoft generates
// from its published Windows metadata (windows-rs 0.58.0, Accessibility/mod.rs) and compared
// with the MinGW-w64 header uiautomationclient.h: both give the same order. A wrong number
// here calls the wrong method, so nothing in this file is typed by hand. Only what the helper uses is listed.

package main

// IUIAutomation, counted from the start of its method table.
const (
	vtAutomation_ElementFromHandle           = 6
	vtAutomation_ElementFromPoint            = 7
	vtAutomation_GetFocusedElement           = 8
	vtAutomation_ElementFromHandleBuildCache = 10
	vtAutomation_ElementFromPointBuildCache  = 11
	vtAutomation_GetFocusedElementBuildCache = 12
	vtAutomation_ControlViewWalker           = 14
	vtAutomation_ControlViewCondition        = 18
	vtAutomation_CreateCacheRequest          = 20
)

// IUIAutomation2, counted from the start of its method table.
const (
	vtAutomation2_SetAutoSetFocus       = 59
	vtAutomation2_SetConnectionTimeout  = 61
	vtAutomation2_SetTransactionTimeout = 63
)

// IUIAutomationElement, counted from the start of its method table.
const (
	vtElement_SetFocus                 = 3
	vtElement_FindAllBuildCache        = 8
	vtElement_BuildUpdatedCache        = 9
	vtElement_GetCachedPropertyValue   = 12
	vtElement_GetCurrentPatternAs      = 14
	vtElement_CurrentIsPassword        = 35
	vtElement_CachedProcessId          = 52
	vtElement_CachedControlType        = 53
	vtElement_CachedName               = 55
	vtElement_CachedHasKeyboardFocus   = 58
	vtElement_CachedIsEnabled          = 60
	vtElement_CachedAutomationId       = 61
	vtElement_CachedClassName          = 62
	vtElement_CachedHelpText           = 63
	vtElement_CachedIsPassword         = 67
	vtElement_CachedNativeWindowHandle = 68
	vtElement_CachedIsOffscreen        = 70
	vtElement_CachedFrameworkId        = 72
	vtElement_CachedBoundingRectangle  = 75
	vtElement_CachedAriaRole           = 77
)

// IUIAutomationElementArray, counted from the start of its method table.
const (
	vtElementArray_Length     = 3
	vtElementArray_GetElement = 4
)

// IUIAutomationCacheRequest, counted from the start of its method table.
const (
	vtCacheRequest_AddProperty              = 3
	vtCacheRequest_SetTreeScope             = 7
	vtCacheRequest_SetTreeFilter            = 9
	vtCacheRequest_SetAutomationElementMode = 11
)

// IUIAutomationTreeWalker, counted from the start of its method table.
const (
	vtTreeWalker_GetParentElementBuildCache = 9
)

// IUIAutomationInvokePattern, counted from the start of its method table.
const (
	vtInvokePattern_Invoke = 3
)

// IUIAutomationTogglePattern, counted from the start of its method table.
const (
	vtTogglePattern_Toggle = 3
)

// IUIAutomationExpandCollapsePattern, counted from the start of its method table.
const (
	vtExpandCollapsePattern_Expand   = 3
	vtExpandCollapsePattern_Collapse = 4
)

// IUIAutomationSelectionItemPattern, counted from the start of its method table.
const (
	vtSelectionItemPattern_Select = 3
)

// IUIAutomationValuePattern, counted from the start of its method table.
const (
	vtValuePattern_SetValue     = 3
	vtValuePattern_CurrentValue = 4
)

// IUIAutomationRangeValuePattern, counted from the start of its method table.
const (
	vtRangeValuePattern_SetValue       = 3
	vtRangeValuePattern_CurrentValue   = 4
	vtRangeValuePattern_CurrentMaximum = 6
	vtRangeValuePattern_CurrentMinimum = 7
)

// IUIAutomationScrollPattern, counted from the start of its method table.
const (
	vtScrollPattern_SetScrollPercent               = 4
	vtScrollPattern_CurrentHorizontalScrollPercent = 5
	vtScrollPattern_CurrentVerticalScrollPercent   = 6
	vtScrollPattern_CurrentHorizontalViewSize      = 7
	vtScrollPattern_CurrentVerticalViewSize        = 8
	vtScrollPattern_CurrentHorizontallyScrollable  = 9
	vtScrollPattern_CurrentVerticallyScrollable    = 10
)

// IUIAutomationTextPattern, counted from the start of its method table.
const (
	vtTextPattern_GetSelection  = 5
	vtTextPattern_DocumentRange = 7
)

// IUIAutomationTextRangeArray, counted from the start of its method table.
const (
	vtTextRangeArray_Length     = 3
	vtTextRangeArray_GetElement = 4
)

// IUIAutomationTextRange, counted from the start of its method table.
const (
	vtTextRange_Clone               = 3
	vtTextRange_GetText             = 12
	vtTextRange_MoveEndpointByRange = 15
)

// Properties.
const (
	propProcessId                         = 30002
	propControlType                       = 30003
	propName                              = 30005
	propHasKeyboardFocus                  = 30008
	propIsEnabled                         = 30010
	propAutomationId                      = 30011
	propClassName                         = 30012
	propHelpText                          = 30013
	propIsPassword                        = 30019
	propNativeWindowHandle                = 30020
	propIsOffscreen                       = 30022
	propFrameworkId                       = 30024
	propBoundingRectangle                 = 30001
	propAriaRole                          = 30101
	propIsDialog                          = 30174
	propIsInvokePatternAvailable          = 30031
	propIsTogglePatternAvailable          = 30041
	propIsValuePatternAvailable           = 30043
	propIsRangeValuePatternAvailable      = 30033
	propIsExpandCollapsePatternAvailable  = 30028
	propIsSelectionItemPatternAvailable   = 30036
	propIsScrollPatternAvailable          = 30034
	propIsTextPatternAvailable            = 30040
	propValueIsReadOnly                   = 30046
	propToggleToggleState                 = 30086
	propExpandCollapseExpandCollapseState = 30070
	propSelectionItemIsSelected           = 30079
	propScrollHorizontallyScrollable      = 30057
	propScrollVerticallyScrollable        = 30058
	propLegacyIAccessibleState            = 30096
)

// Patterns.
const (
	patInvoke         = 10000
	patValue          = 10002
	patRangeValue     = 10003
	patScroll         = 10004
	patExpandCollapse = 10005
	patSelectionItem  = 10010
	patText           = 10014
	patToggle         = 10015
)

// patternIDs names the interface of each pattern. A pattern is always asked for by it: what is handed
// back without that may have another table.
var patternIDs = map[uintptr]guid{
	patInvoke:         guid{0xfb377fbe, 0x8ea6, 0x46d5, [8]byte{0x9c, 0x73, 0x64, 0x99, 0x64, 0x2d, 0x30, 0x59}},
	patValue:          guid{0xa94cd8b1, 0x0844, 0x4cd6, [8]byte{0x9d, 0x2d, 0x64, 0x05, 0x37, 0xab, 0x39, 0xe9}},
	patRangeValue:     guid{0x59213f4f, 0x7346, 0x49e5, [8]byte{0xb1, 0x20, 0x80, 0x55, 0x59, 0x87, 0xa1, 0x48}},
	patScroll:         guid{0x88f4d42a, 0xe881, 0x459d, [8]byte{0xa7, 0x7c, 0x73, 0xbb, 0xbb, 0x7e, 0x02, 0xdc}},
	patExpandCollapse: guid{0x619be086, 0x1f4e, 0x4ee4, [8]byte{0xba, 0xfa, 0x21, 0x01, 0x28, 0x73, 0x87, 0x30}},
	patSelectionItem:  guid{0xa8efa66a, 0x0fda, 0x421a, [8]byte{0x91, 0x94, 0x38, 0x02, 0x1f, 0x35, 0x78, 0xea}},
	patText:           guid{0x32eba289, 0x3583, 0x42c9, [8]byte{0x9c, 0x59, 0x3b, 0x6d, 0x9a, 0x1e, 0x9b, 0x6a}},
	patToggle:         guid{0x94cf8058, 0x9b8d, 0x4ab9, [8]byte{0x8b, 0xfd, 0x4c, 0xd0, 0xa3, 0x3c, 0x8c, 0x70}},
}

// Control types.
const (
	ctButton       = 50000
	ctCalendar     = 50001
	ctCheckBox     = 50002
	ctComboBox     = 50003
	ctEdit         = 50004
	ctHyperlink    = 50005
	ctImage        = 50006
	ctListItem     = 50007
	ctList         = 50008
	ctMenu         = 50009
	ctMenuBar      = 50010
	ctMenuItem     = 50011
	ctProgressBar  = 50012
	ctRadioButton  = 50013
	ctScrollBar    = 50014
	ctSlider       = 50015
	ctSpinner      = 50016
	ctStatusBar    = 50017
	ctTab          = 50018
	ctTabItem      = 50019
	ctText         = 50020
	ctToolBar      = 50021
	ctToolTip      = 50022
	ctTree         = 50023
	ctTreeItem     = 50024
	ctCustom       = 50025
	ctGroup        = 50026
	ctThumb        = 50027
	ctDataGrid     = 50028
	ctDataItem     = 50029
	ctDocument     = 50030
	ctSplitButton  = 50031
	ctWindow       = 50032
	ctPane         = 50033
	ctHeader       = 50034
	ctHeaderItem   = 50035
	ctTable        = 50036
	ctTitleBar     = 50037
	ctSeparator    = 50038
	ctSemanticZoom = 50039
	ctAppBar       = 50040
)
