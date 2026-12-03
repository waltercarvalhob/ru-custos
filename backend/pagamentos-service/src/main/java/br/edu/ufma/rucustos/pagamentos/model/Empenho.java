package br.edu.ufma.rucustos.pagamentos.model;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;

import java.math.BigDecimal;
import java.time.LocalDate;

/**
 * Valor de um empenho, informado a mao. O valor pago nao fica aqui: e somado a partir dos
 * lancamentos do Controle Financeiro (RU ou Bolsas e Auxilios) que citam o mesmo numero.
 */
@Entity
@Table(name = "empenhos", uniqueConstraints = @UniqueConstraint(columnNames = {"setor", "numero"}))
public class Empenho {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @NotNull
    @Pattern(regexp = "RU|AUXILIOS")
    private String setor;

    @NotBlank
    private String numero;

    private Integer ano;

    @Column(name = "numero_contrato")
    private String numeroContrato;

    @Column(precision = 15, scale = 2)
    private BigDecimal valor;

    // Dados da planilha de controle de empenhos (opcionais): para que serve o empenho, processo SEI
    // e o saldo que a planilha informava na data indicada, para conferir com o saldo calculado.
    @Column(length = 1000)
    private String destinacao;

    @Column(name = "processo_sei")
    private String processoSei;

    @Column(name = "saldo_planilha", precision = 15, scale = 2)
    private BigDecimal saldoPlanilha;

    @Column(name = "data_saldo_planilha")
    private LocalDate dataSaldoPlanilha;

    public Long getId() {
        return id;
    }

    public void setId(Long id) {
        this.id = id;
    }

    public String getSetor() {
        return setor;
    }

    public void setSetor(String setor) {
        this.setor = setor;
    }

    public String getNumero() {
        return numero;
    }

    public void setNumero(String numero) {
        this.numero = numero;
    }

    public Integer getAno() {
        return ano;
    }

    public void setAno(Integer ano) {
        this.ano = ano;
    }

    public String getNumeroContrato() {
        return numeroContrato;
    }

    public void setNumeroContrato(String numeroContrato) {
        this.numeroContrato = numeroContrato;
    }

    public BigDecimal getValor() {
        return valor;
    }

    public void setValor(BigDecimal valor) {
        this.valor = valor;
    }

    public String getDestinacao() {
        return destinacao;
    }

    public void setDestinacao(String destinacao) {
        this.destinacao = destinacao;
    }

    public String getProcessoSei() {
        return processoSei;
    }

    public void setProcessoSei(String processoSei) {
        this.processoSei = processoSei;
    }

    public BigDecimal getSaldoPlanilha() {
        return saldoPlanilha;
    }

    public void setSaldoPlanilha(BigDecimal saldoPlanilha) {
        this.saldoPlanilha = saldoPlanilha;
    }

    public LocalDate getDataSaldoPlanilha() {
        return dataSaldoPlanilha;
    }

    public void setDataSaldoPlanilha(LocalDate dataSaldoPlanilha) {
        this.dataSaldoPlanilha = dataSaldoPlanilha;
    }
}
