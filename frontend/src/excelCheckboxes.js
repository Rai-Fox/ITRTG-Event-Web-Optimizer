import { appendMarkupInsideElement, findElement, getChildElements } from "write-excel-file/utility";

// Excel stores an in-cell checkbox as a boolean whose style references a shared
// feature property bag (MS-XLSX §2.3.9). The four bags are indexed from zero.
const namespace = "http://schemas.microsoft.com/office/spreadsheetml/2022/featurepropertybag";
const part = "featurePropertyBag/featurePropertyBag.xml";
const controls = `<FeaturePropertyBags xmlns="${namespace}">
  <bag type="Checkbox"/>
  <bag type="XFControls"><bagId k="CellControl">0</bagId></bag>
  <bag type="XFComplement"><bagId k="XFControls">1</bagId></bag>
  <bag type="XFComplements" extRef="XFComplementsMapperExtRef">
    <a k="MappedFeaturePropertyBags"><bagId>2</bagId></a>
  </bag>
</FeaturePropertyBags>`;
const extension = `<extLst>
  <ext uri="{C7286773-470A-42A8-94C5-96B5CB345126}" xmlns:xfpb="${namespace}">
    <xfpb:xfComplement i="0"/>
  </ext>
</extLst>`;

export function excelCheckboxes(sheet, columnIndex) {
  // The writer assigns style IDs as it visits cells, before it emits styles.xml.
  const styles = new Set();
  return {
    files: {
      write: { files: () => ({ ["xl/" + part]: controls }) },
      transform: {
        "[Content_Types].xml": {
          insert: () => `<Override PartName="/xl/${part}" ContentType="application/vnd.ms-excel.featurepropertybag+xml"/>`,
        },
        "xl/_rels/workbook.xml.rels": {
          insert: () => `<Relationship Id="rIdCheckboxes" Type="http://schemas.microsoft.com/office/2022/11/relationships/FeaturePropertyBag" Target="${part}"/>`,
        },
        "xl/worksheets/sheet{id}.xml": {
          transformElementAttributes(tag, attributes, index, options) {
            if (tag === "c" && options.sheet === sheet && index === columnIndex && attributes.t === "b") {
              styles.add(Number(attributes.s));
            }
            return attributes;
          },
        },
        "xl/styles.xml": {
          transform(xml) {
            const formats = getChildElements(xml, findElement(xml, "cellXfs"));
            // Insert from the end so earlier XML offsets stay valid.
            for (const id of [...styles].sort((a, b) => b - a)) {
              xml = appendMarkupInsideElement(xml, formats[id], extension);
            }
            return xml;
          },
        },
      },
    },
  };
}
