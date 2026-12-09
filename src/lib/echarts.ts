// Only the chart parts the app uses, instead of the whole chart library (much less for phones to download).
// Add a chart type or component here before using it in an option, or it will not draw.
import * as echarts from "echarts/core";
import { BarChart, CustomChart, EffectScatterChart, HeatmapChart, LineChart, MapChart, PieChart, TreemapChart } from "echarts/charts";
import {
  CalendarComponent, DatasetComponent, GeoComponent, GridComponent, LegendComponent, TitleComponent,
  TooltipComponent, VisualMapComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

echarts.use([
  BarChart, CustomChart, EffectScatterChart, HeatmapChart, LineChart, MapChart, PieChart, TreemapChart,
  CalendarComponent, DatasetComponent, GeoComponent, GridComponent, LegendComponent, TitleComponent,
  TooltipComponent, VisualMapComponent, CanvasRenderer,
]);

export { echarts };
