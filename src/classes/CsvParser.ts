import type { Options } from "csv-parse";
import { parse } from "csv-parse";
import { DateTime } from "luxon";
import fs from "node:fs";
import { hashObject } from "../utils/hashUtils";
import type { Columns } from "./Columns";
import type { ConfigManager } from "./ConfigManager";
import type { Statement } from "./Statement";
import { StatementType } from "./Statement";

type CsvLine = string[];

export class CsvParser {
  private readonly configManager: ConfigManager;
  private readonly model: string;
  private readonly columns: Columns;
  private readonly fromDate?: DateTime;
  private readonly toDate?: DateTime;
  private readonly accountFilter?: string;
  private readonly decimals_separator: string;
  private readonly thousands_separator: string;
  private readonly typeMapping: Record<string, string>;

  /**
   * Creates a new CsvParser instance
   * @param configManager The configuration manager instance
   * @param model The model name to use for parsing
   * @param columns The column mapping configuration
   * @param account Optional account filter
   * @param fromDate Optional start date filter
   * @param toDate Optional end date filter
   */
  constructor(
    configManager: ConfigManager,
    model: string,
    columns: Columns,
    _account?: string,
    fromDate?: DateTime,
    toDate?: DateTime,
  ) {
    this.configManager = configManager;
    this.model = model;
    this.columns = columns;
    this.accountFilter = configManager.getAccountFilter(_account);
    this.fromDate = fromDate;
    this.toDate = toDate;
    this.decimals_separator = configManager.getModelDecimalsSeparator(model);
    this.thousands_separator = this.decimals_separator == "." ? "," : ".";
    this.typeMapping = configManager.getModelTypeMapping(model);
  }

  private getReference(line: CsvLine): string {
    let reference = "";
    if (this.columns.reference) {
      const col = this.columns.reference - 1;
      reference = line[col] ?? "";
    }
    if (!reference) reference = hashObject(line);
    return reference;
  }

  // If the account column is defined, return the value from the line
  // Otherwise, return undefined
  private getAccount(line: CsvLine): string | undefined {
    if (this.columns.account) {
      const col = this.columns.account - 1;
      return line[col];
    }
    return undefined;
  }

  private getLabel(line: CsvLine): string | undefined {
    if (this.columns.label) {
      const col = this.columns.label - 1;
      return line[col];
    }
    return undefined;
  }

  private getMemo(line: CsvLine): string | undefined {
    if (this.columns.memo) {
      const col = this.columns.memo - 1;
      return line[col];
    }
    return undefined;
  }

  private parseNumberColumn(line: CsvLine, colIndex?: number | null): number {
    if (!colIndex) return 0;
    const str = line[colIndex - 1];
    if (!str || str.trim() === "") return 0;
    const val = parseFloat(str.replaceAll(this.thousands_separator, "").replace(this.decimals_separator, "."));
    return isNaN(val) ? 0 : val;
  }

  private getAmount(line: CsvLine): number {
    return (
      this.parseNumberColumn(line, this.columns.amount) +
      this.parseNumberColumn(line, this.columns.credit) -
      Math.abs(this.parseNumberColumn(line, this.columns.debit))
    );
  }

  private getNumberField(line: CsvLine, colIndex?: number | null): number | undefined {
    if (colIndex) {
      const str = line[colIndex - 1];
      if (str && str.trim() !== "") {
        const val = parseFloat(str.replaceAll(this.thousands_separator, "").replace(this.decimals_separator, "."));
        return isNaN(val) ? undefined : val;
      }
    }
    return undefined;
  }

  private getStringField(line: CsvLine, colIndex?: number | null): string | undefined {
    if (colIndex) {
      const str = line[colIndex - 1];
      return str && str.trim() !== "" ? str : undefined;
    }
    return undefined;
  }

  private getCategory(line: CsvLine): string {
    const col = this.columns.category - 1;
    return line[col] ?? "";
  }

  private getType(line: CsvLine, amount: number): StatementType {
    if (this.columns.type) {
      const col = this.columns.type - 1;
      const raw = line[col];
      if (raw && raw.trim() !== "") {
        const label = this.typeMapping[raw.trim()] ?? raw.trim();
        const matched = (Object.values(StatementType) as string[]).find(
          (value) => value.toLowerCase() === label.toLowerCase(),
        );
        if (matched) {
          return matched as StatementType;
        }
      }
    }
    return amount >= 0 ? StatementType.Credit : StatementType.Debit;
  }

  private getPayee(line: CsvLine): string {
    const col = this.columns.payee - 1;
    return line[col] ?? "";
  }

  private getDate(line: CsvLine): DateTime {
    const col = this.columns.date - 1;
    const dateStr = line[col] ?? "";
    const locale = this.configManager.getModelLocale(this.model);
    const dt = DateTime.fromFormat(dateStr, this.configManager.getModelDateFormat(this.model), {
      zone: "UTC",
      ...(locale ? { locale } : {}),
    });
    if (!dt.isValid) {
      throw new Error(`Invalid date format: ${dateStr}`);
    }
    return dt;
  }

  /**
   * Parses a CSV file and returns an array of statements
   * @param csvFilePath The path to the CSV file to parse
   * @returns A promise that resolves to an array of statements
   * @throws Error if the CSV file cannot be parsed
   */
  public async parseCsv(csvFilePath: string): Promise<Statement[]> {
    const statements: Statement[] = [];

    return new Promise((resolve, reject) => {
      const opts: Options = {
        delimiter: this.configManager.getModelDelimiter(this.model),
        from_line: this.configManager.getModelFromLine(this.model),
        to_line: this.configManager.getModelToLine(this.model),
        relaxQuotes: true,
        relax_column_count: this.configManager.getModelRelaxColumnCount(this.model),
      };
      const parser = parse(opts);
      // console.log("parser", opts, this.account, this.fromDate);
      parser
        .on("error", (error: Error) => {
          reject(error);
        })
        .on("data", (line: CsvLine) => {
          // console.log("data", line);
          try {
            const amount = this.getAmount(line);
            const statement: Statement = {
              date: this.getDate(line),
              payee: this.getPayee(line),
              category: this.getCategory(line),
              amount,
              type: this.getType(line, amount),
              memo: this.getMemo(line),
              label: this.getLabel(line),
              reference: this.getReference(line),
              account: this.getAccount(line),
              feeAmount: this.getNumberField(line, this.columns.fee_amount),
              underCurrency: this.getStringField(line, this.columns.under_currency),
              exchangeRate: this.getNumberField(line, this.columns.exchange_rate),
              currency: this.getStringField(line, this.columns.currency),
              ticker: this.getStringField(line, this.columns.ticker),
              isin: this.getStringField(line, this.columns.isin),
              securityName: this.getStringField(line, this.columns.security_name),
              shares: this.getNumberField(line, this.columns.shares),
              price: this.getNumberField(line, this.columns.price),
            };

            let emit = true;
            if (this.accountFilter && statement.account && this.accountFilter !== statement.account) {
              // console.log(this.account, statement);
              emit = false;
            }
            if (this.fromDate && statement.date < this.fromDate) {
              emit = false;
            }
            if (this.toDate && statement.date > this.toDate.endOf("day")) {
              emit = false;
            }
            if (emit) {
              statements.push(statement);
            }
          } catch (error) {
            console.error(`Error parsing line: ${line.join(",")}`, error);
          }
        })
        .on("end", () => {
          resolve(statements);
        });
      fs.createReadStream(csvFilePath, this.configManager.getModelEncoding(this.model)).pipe(parser);
    });
  }
}
